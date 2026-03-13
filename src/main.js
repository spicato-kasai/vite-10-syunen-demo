import "./style.css";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import AmmoInit from "ammo.js";

// ── 定数 ──────────────────────────────────────────
const VIEW_SIZE = 500; // canvas 描画サイズ
const BOX_W = 500; // 箱の幅（物理単位 = px相当）
const BOX_H = 500; // 箱の高さ
const HALF_W = BOX_W / 2; // 250
const HALF_H = BOX_H / 2; // 250
const WALL_T = 20; // 壁の厚さ
const DEPTH = 60; // 物理形状のZ厚み（2D固定）
const STONE_COUNT = 10;
const STONE_R = 70; // 石の半径
const FLOOR_Y = -HALF_H; // 箱の床上面 y
const REST_Y = FLOOR_Y + STONE_R;
const CLEAR_HOLD = 90; // 静止判定の継続フレーム数

// ── DOM ──────────────────────────────────────────
const gameEl = document.getElementById("game");
const statusEl = document.getElementById("status");
const restartEl = document.getElementById("restart");

// ── Three.js ─────────────────────────────────────
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf8f6f0);

// OrthographicCamera で真正面から見る（純粋2D表示）
// ビューポートは [-800, 800] x [-500, 500] でゲーム領域と外周が見える広さ
const ORTHO_W = 1600;
const ORTHO_H = 1000;
const camera = new THREE.OrthographicCamera(-ORTHO_W / 2, ORTHO_W / 2, ORTHO_H / 2, -ORTHO_H / 2, -500, 500);
camera.position.z = 100;

const canvas = document.getElementById("game_canvas");
const renderer = new THREE.WebGLRenderer({ antialias: true, canvas });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(VIEW_SIZE, VIEW_SIZE, false);

scene.add(new THREE.AmbientLight(0xffffff, 1.2));
const dir = new THREE.DirectionalLight(0xffffff, 0.6);
dir.position.set(1, 1, 1);
scene.add(dir);

// ── Raycaster ─────────────────────────────────────
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();

// ── 物理 ──────────────────────────────────────────
let Ammo;
let world;
let tmpTransform;

// ── ゲーム状態 ─────────────────────────────────────
const stones = [];
let settledFrames = 0;
let lastTime = performance.now();

// ── カメラコントロール ─────────────────────────────
let controls;

// ── ドラッグ状態 ───────────────────────────────────
let dragStone = null;
const prevPos2 = new THREE.Vector2();
const dragVel2 = new THREE.Vector2();

// ── エントリ ──────────────────────────────────────
init();

async function init() {
	statusEl.textContent = "Ammo 初期化中...";
	Ammo = typeof AmmoInit === "function" ? await AmmoInit() : AmmoInit;
	setupPhysics();
	createOuterFloor();
	createBox();
	spawnStones();

	// OrbitControls（2Dビューなので回転はオフ、パン＆ズームのみ）
	controls = new OrbitControls(camera, renderer.domElement);
	controls.enableRotate = false;
	controls.enableDamping = true;
	controls.dampingFactor = 0.1;

	bindEvents();
	statusEl.textContent = "小石をドラッグして箱の中へ！";
	requestAnimationFrame(animate);
}

// ── 物理ワールド ──────────────────────────────────
function setupPhysics() {
	const cfg = new Ammo.btDefaultCollisionConfiguration();
	const disp = new Ammo.btCollisionDispatcher(cfg);
	const bp = new Ammo.btDbvtBroadphase();
	const sol = new Ammo.btSequentialImpulseConstraintSolver();
	world = new Ammo.btDiscreteDynamicsWorld(disp, bp, sol, cfg);
	world.setGravity(new Ammo.btVector3(0, -1200, 0));
	tmpTransform = new Ammo.btTransform();
}

function makeBody(mesh, shape, mass, x, y) {
	mesh.position.set(x, y, 0);
	scene.add(mesh);

	const t = new Ammo.btTransform();
	t.setIdentity();
	t.setOrigin(new Ammo.btVector3(x, y, 0));
	const ms = new Ammo.btDefaultMotionState(t);
	const ii = new Ammo.btVector3(0, 0, 0);
	if (mass > 0) shape.calculateLocalInertia(mass, ii);
	const body = new Ammo.btRigidBody(new Ammo.btRigidBodyConstructionInfo(mass, ms, shape, ii));

	// Z軸方向を完全固定（2D化）
	body.setLinearFactor(new Ammo.btVector3(1, 1, 0));
	body.setAngularFactor(new Ammo.btVector3(0, 0, 1));

	world.addRigidBody(body);
	return body;
}

function makeStaticRect(w, h, x, y, color, showEdge = false) {
	const geo = new THREE.PlaneGeometry(w, h);
	const mat = new THREE.MeshStandardMaterial({ color, side: THREE.DoubleSide });
	const mesh = new THREE.Mesh(geo, mat);

	if (showEdge) {
		const eg = new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, h));
		mesh.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x000000 })));
	}

	const shape = new Ammo.btBoxShape(new Ammo.btVector3(w / 2, h / 2, DEPTH / 2));
	shape.setMargin(0.05);
	makeBody(mesh, shape, 0, x, y);
}

// 箱の外の広い地面 ＋ 画面端の左右壁（石が画面外に出ないように）
function createOuterFloor() {
	// 広い地面
	makeStaticRect(ORTHO_W * 2, WALL_T, 0, FLOOR_Y - WALL_T / 2, 0xdedad4);
	// 左端の壁
	makeStaticRect(WALL_T, ORTHO_H * 2, -ORTHO_W / 2 - WALL_T / 2, 0, 0xc8c4bc, true);
	// 右端の壁
	makeStaticRect(WALL_T, ORTHO_H * 2, ORTHO_W / 2 + WALL_T / 2, 0, 0xc8c4bc, true);
}

// 箱本体：床・左壁・右壁（上は開口）
function createBox() {
	const beige = 0xf5f0e8;
	// 床
	makeStaticRect(BOX_W, WALL_T, 0, FLOOR_Y - WALL_T / 2, beige, true);
	// 左壁
	makeStaticRect(WALL_T, BOX_H + WALL_T, -HALF_W - WALL_T / 2, FLOOR_Y + BOX_H / 2 - WALL_T / 2, beige, true);
	// 右壁
	makeStaticRect(WALL_T, BOX_H + WALL_T, HALF_W + WALL_T / 2, FLOOR_Y + BOX_H / 2 - WALL_T / 2, beige, true);
}

// ── 石の生成・削除 ────────────────────────────────
function spawnStones() {
	clearStones();

	const COLORS = [0xc0756c, 0xd4957a, 0xb5a090, 0x8aab8a, 0x7a9ab5, 0xb5907a, 0xa08888, 0x8899aa, 0xaaaa88, 0x998877];

	for (let i = 0; i < STONE_COUNT; i++) {
		const geo = new THREE.CircleGeometry(STONE_R, 24);
		const mat = new THREE.MeshStandardMaterial({ color: COLORS[i] });
		const mesh = new THREE.Mesh(geo, mat);

		// エッジ
		const eg = new THREE.EdgesGeometry(new THREE.CircleGeometry(STONE_R, 24));
		mesh.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x333333 })));

		// 左右に5個ずつ散らばせる
		const side = i < 5 ? -1 : 1;
		const idx = i % 5;
		const x = side * (HALF_W + 160 + (Math.random() - 0.5) * 80);
		const y = REST_Y + idx * (STONE_R * 2 + 20) + (Math.random() - 0.5) * 20;

		const shape = new Ammo.btSphereShape(STONE_R);
		shape.setMargin(0.05);

		const body = makeBody(mesh, shape, 20, x, y);
		body.setFriction(0.8);
		body.setRollingFriction(0.2);
		body.setDamping(0.4, 0.6);

		stones.push({ mesh, body });
	}

	settledFrames = 0;
	statusEl.textContent = "小石をドラッグして箱の中へ！";
}

function clearStones() {
	while (stones.length > 0) {
		const { body, mesh } = stones.pop();
		world.removeRigidBody(body);
		scene.remove(mesh);
	}
}

// ── マウス → ワールド座標（2D Ortho用）────────────
function getNDC(event) {
	const rect = renderer.domElement.getBoundingClientRect();
	mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
	mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
}

function mouseToWorld() {
	// カメラが動いても正確に変換できるよう unproject を使う
	const v = new THREE.Vector3(mouse.x, mouse.y, 0).unproject(camera);
	return new THREE.Vector2(v.x, v.y);
}

// ── ドラッグ ──────────────────────────────────────
function onPointerDown(e) {
	getNDC(e);
	raycaster.setFromCamera(mouse, camera);

	const hits = raycaster.intersectObjects(
		stones.map((s) => s.mesh),
		true,
	);
	if (!hits.length) return;

	const stone = stones.find((s) => s.mesh === hits[0].object || s.mesh === hits[0].object.parent);
	if (!stone) return;

	dragStone = stone;
	stone.body.setCollisionFlags(stone.body.getCollisionFlags() | 2); // kinematic
	stone.body.setActivationState(4);

	const wp = mouseToWorld();
	prevPos2.copy(wp);
	dragVel2.set(0, 0);
	if (controls) controls.enabled = false; // ドラッグ中はカメラ操作を無効
	renderer.domElement.style.cursor = "grabbing";
}

function onPointerMove(e) {
	if (!dragStone) return;
	getNDC(e);

	const wp = mouseToWorld();
	dragVel2.subVectors(wp, prevPos2);
	prevPos2.copy(wp);

	const t = new Ammo.btTransform();
	t.setIdentity();
	t.setOrigin(new Ammo.btVector3(wp.x, wp.y, 0));
	dragStone.body.getMotionState().setWorldTransform(t);
	dragStone.body.setWorldTransform(t);
	dragStone.mesh.position.set(wp.x, wp.y, 0);
}

function onPointerUp() {
	if (!dragStone) return;
	const stone = dragStone;
	dragStone = null;

	stone.body.setCollisionFlags(stone.body.getCollisionFlags() & ~2);
	stone.body.setActivationState(1);
	stone.body.activate();

	// ドラッグ速度をそのまま初速として与える
	const sc = 14;
	stone.body.setLinearVelocity(new Ammo.btVector3(dragVel2.x * sc, dragVel2.y * sc, 0));
	if (controls) controls.enabled = true; // カメラ操作を再有効化
	renderer.domElement.style.cursor = "grab";
}

// ── イベント登録 ──────────────────────────────────
function bindEvents() {
	const el = renderer.domElement;
	el.style.cursor = "grab";
	el.addEventListener("pointerdown", onPointerDown);
	el.addEventListener("pointermove", onPointerMove);
	el.addEventListener("pointerup", onPointerUp);
	el.addEventListener("pointerleave", onPointerUp);
	restartEl.addEventListener("click", () => spawnStones());
	window.addEventListener("resize", onResize);
	onResize();
}

function onResize() {
	const side = Math.min(500, Math.floor(gameEl.clientWidth));
	renderer.setSize(side, side, false);
}

// ── アニメーション ─────────────────────────────────
function animate(now) {
	const dt = Math.min((now - lastTime) / 1000, 1 / 30);
	lastTime = now;

	world.stepSimulation(dt, 10);

	for (const stone of stones) {
		if (stone === dragStone) continue;
		const ms = stone.body.getMotionState();
		if (!ms) continue;
		ms.getWorldTransform(tmpTransform);
		const o = tmpTransform.getOrigin();
		const r = tmpTransform.getRotation();
		stone.mesh.position.set(o.x(), o.y(), 0);
		stone.mesh.quaternion.set(r.x(), r.y(), r.z(), r.w());
	}

	if (controls) controls.update();
	updateClear();
	renderer.render(scene, camera);
	requestAnimationFrame(animate);
}

// ── クリア判定 ────────────────────────────────────
function inBox(p) {
	return Math.abs(p.x) < HALF_W - STONE_R * 0.5 && p.y <= REST_Y + 30 && p.y >= FLOOR_Y - WALL_T;
}

function updateClear() {
	const cnt = stones.filter((s) => inBox(s.mesh.position)).length;
	let done = cnt === STONE_COUNT;

	if (done) {
		for (const s of stones) {
			const lv = s.body.getLinearVelocity();
			const av = s.body.getAngularVelocity();
			if (Math.hypot(lv.x(), lv.y()) > 15 || Math.abs(av.z()) > 3) {
				done = false;
				break;
			}
		}
	}

	settledFrames = done ? settledFrames + 1 : 0;

	if (settledFrames >= CLEAR_HOLD) {
		statusEl.textContent = "🎉 クリア！ 10個の小石が箱の中で静止しました！";
	} else {
		statusEl.textContent = `箱の中: ${cnt} / ${STONE_COUNT} 個　←　ドラッグして入れよう`;
	}
}
