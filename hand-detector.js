/**
 * hand-detector.js — AI ตรวจจับ "คนยกมือแบมือเรียกหุ่นยนต์"
 * ------------------------------------------------------------------
 * ใช้ MediaPipe Gesture Recognizer (ของ Google) ทำงานในเบราว์เซอร์ล้วน ๆ
 *   - ไม่ต้องมีเซิร์ฟเวอร์ AI แยก ไม่ต้องมีการ์ดจอแยก
 *   - เปิดหน้าเว็บ = AI ทำงาน ปิดหน้า = AI หยุด
 *
 * วิธีใช้สั้น ๆ (ดูละเอียดใน README.md):
 *   import { HandCallDetector } from "./hand-detector.js";
 *   const det = new HandCallDetector({ video, canvas });
 *   det.addEventListener("call", (e) => console.log("มีคนเรียก!", e.detail));
 *   det.addEventListener("stop", (e) => console.log("กำมือ = สั่งหยุด", e.detail));
 *   await det.start();   // เข้าแท็บ = เปิดกล้อง + เริ่ม AI
 *   det.stop();          // ออกจากแท็บ = ปิดกล้อง
 */

const MP_VERSION = "0.10.21";

/**
 * ที่อยู่ไฟล์ AI 3 ไฟล์
 * ตอนนี้โหลดจากอินเทอร์เน็ต — ถ้าวันแข่งไม่มีเน็ต ให้ดาวน์โหลดมาเก็บในเครื่อง
 * แล้วส่ง paths ใหม่ตอนสร้าง HandCallDetector (ดู README หัวข้อ "ใช้แบบไม่มีเน็ต")
 */
export const DEFAULT_PATHS = {
  lib: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/vision_bundle.mjs`,
  wasm: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`,
  model:
    "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task",
  // โมเดลท่าทางร่างกาย (ใช้เฉพาะตอนเปิด pose: true — ไว้ตามตัวคนตอนหุ่นเดินไปหา)
  poseModel:
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
};

/**
 * ไฟล์ AI ชุดเดียวกันที่เก็บไว้ในเครื่อง (โหลดด้วย "โหลดไฟล์AI-ใช้แบบไม่มีเน็ต.bat")
 * ถ้ามีไฟล์ครบ โปรแกรมจะใช้ชุดในเครื่องเองอัตโนมัติ → ไม่ต้องใช้อินเทอร์เน็ตเลย
 */
const LOCAL_DIR = new URL("./libs/mediapipe/", import.meta.url).href;
export const LOCAL_PATHS = {
  lib: LOCAL_DIR + "vision_bundle.mjs",
  wasm: LOCAL_DIR + "wasm",
  model: LOCAL_DIR + "gesture_recognizer.task",
  poseModel: LOCAL_DIR + "pose_landmarker_lite.task",
};

/** สคริปต์โหลดจะเขียนไฟล์ ready.txt เป็นไฟล์สุดท้าย เมื่อโหลดครบทุกไฟล์แล้วเท่านั้น */
async function localFilesReady() {
  try {
    const r = await fetch(LOCAL_DIR + "ready.txt", { method: "HEAD", cache: "no-store" });
    return r.ok;
  } catch {
    return false;
  }
}

/** ค่าที่ปรับจูนได้ (หน้าเว็บเดโมมีแถบเลื่อนให้ปรับ) */
export const DEFAULT_SETTINGS = {
  minHandDetection: 0.35, // AI ต้องมั่นใจแค่ไหนว่า "นี่คือมือ" (ต่ำ = เห็นมือคนไกล/แสงน้อยง่ายขึ้น แต่อาจเห็นของอื่นเป็นมือ)
  minScore: 0.6, // AI ต้องมั่นใจอย่างน้อยเท่านี้ (0-1) ถึงจะเชื่อว่าเป็นท่านั้นจริง
  holdMs: 800, // ต้องแบมือค้างนานกี่มิลลิวินาที ถึงนับว่า "เรียก" (กันโบกมือผ่าน ๆ)
  fistHoldMs: 600, // ต้องกำมือค้างนานเท่าไร ถึงนับว่า "สั่งหยุด"
  cooldownMs: 3000, // เรียกแล้ว ต้องรอกี่มิลลิวินาทีถึงจะเรียกซ้ำได้ (กันสั่งรัว ๆ)
  graceMs: 250, // AI มองหลุดไปแป๊บเดียวไม่เป็นไร ไม่ต้องเริ่มนับเวลาใหม่
  requireRaised: true, // ต้อง "ยก" มือ (นิ้วชี้ขึ้น + สูงกว่าเส้น) ด้วยไหม
  raiseLine: 0.65, // เส้นยกมือ: 0 = ขอบบนภาพ, 1 = ขอบล่าง — ข้อมือต้องอยู่สูงกว่าเส้นนี้
  centerZone: 0.2, // ความกว้างโซน "ตรงหน้า" ตรงกลางภาพ (0.2 = 20% ของความกว้างภาพ)
  nearPalm: 0.2, // ขนาดฝ่ามือ >= ค่านี้ = "ใกล้" (มือใหญ่ในภาพ = คนอยู่ใกล้)
  farPalm: 0.08, // ขนาดฝ่ามือ <= ค่านี้ = "ไกล"
  flipDirection: false, // ถ้ากล้องบางรุ่นส่งภาพกลับด้านมา ให้เปิดอันนี้เพื่อสลับซ้าย/ขวา
  mirror: true, // แสดงภาพแบบกระจกเงา (แค่การแสดงผล ไม่มีผลกับทิศที่ AI คำนวณ)
  numHands: 4, // จับมือพร้อมกันได้สูงสุดกี่มือ (หลายคนยืนหน้ากล้อง)
  numPoses: 3, // (โหมด pose) ตามตัวคนพร้อมกันได้สูงสุดกี่คน
};

/** ชื่อท่ามือภาษาไทย — 8 ท่านี้คือท่าที่โมเดลของ Google รู้จักมาตั้งแต่แรก */
export const GESTURE_TH = {
  Open_Palm: "แบมือ ✋",
  Closed_Fist: "กำมือ ✊",
  Pointing_Up: "ชี้ขึ้น ☝",
  Thumb_Up: "ยกนิ้วโป้ง 👍",
  Thumb_Down: "คว่ำนิ้วโป้ง 👎",
  Victory: "ชูสองนิ้ว ✌",
  ILoveYou: "I Love You 🤟",
  None: "ไม่ใช่ท่าที่รู้จัก",
};

export const DIRECTION_TH = { left: "ซ้ายของหุ่น", center: "ตรงหน้าหุ่น", right: "ขวาของหุ่น" };
export const DISTANCE_TH = { near: "ใกล้", mid: "กลาง", far: "ไกล" };

// หมายเลขจุดบนมือ (MediaPipe หาให้ 21 จุด: 0 = ข้อมือ, 9 = โคนนิ้วกลาง ...)
const WRIST = 0;
const MIDDLE_MCP = 9;

// หมายเลขจุดบนตัวคน (Pose หาให้ 33 จุด) — ใช้แค่ไหล่กับข้อมือ
const L_SHOULDER = 11;
const R_SHOULDER = 12;
const L_WRIST = 15;
const R_WRIST = 16;

/** แปลง error ของกล้องเป็นภาษาคน */
export function cameraErrorText(err) {
  const name = err && err.name;
  if (name === "NotAllowedError") return "ไม่ได้รับอนุญาตให้ใช้กล้อง — กดรูปกล้องที่แถบที่อยู่เว็บ แล้วเลือก 'อนุญาต'";
  if (name === "NotFoundError") return "ไม่พบกล้อง — ตรวจว่าเสียบกล้อง USB แล้ว";
  if (name === "NotReadableError") return "กล้องถูกโปรแกรมอื่นใช้อยู่ — ปิด Zoom / LINE / Teams / แอปกล้อง แล้วลองใหม่";
  if (name === "OverconstrainedError") return "กล้องที่เลือกไว้หายไป — เลือกกล้องใหม่";
  return (err && err.message) || String(err);
}

export class HandCallDetector extends EventTarget {
  /**
   * @param {object} opts
   * @param {HTMLVideoElement} opts.video  แท็ก <video> ที่จะแสดงภาพกล้อง (จำเป็น)
   * @param {HTMLCanvasElement} [opts.canvas] แท็ก <canvas> ที่วางทับวิดีโอ ไว้วาดจุดบนมือ
   * @param {object} [opts.settings] ค่าที่อยากเปลี่ยนจาก DEFAULT_SETTINGS
   * @param {object} [opts.paths] ที่อยู่ไฟล์ AI (ใช้ตอนทำแบบไม่มีเน็ต)
   * @param {string} [opts.deviceId] รหัสกล้องที่จะใช้ (ไม่ใส่ = กล้องหลักของเครื่อง)
   * @param {boolean} [opts.globalEvents=true] ส่งเหตุการณ์ "robot:call" / "robot:stop" ไปที่ window ด้วย
   * @param {boolean} [opts.pose=false] เปิดโมเดลท่าทางร่างกายด้วย (ตามตัวคนได้แม้ลดมือลงแล้ว)
   */
  constructor(opts = {}) {
    super();
    if (!opts.video) throw new Error("ต้องส่ง video มาด้วย");
    this.usePose = !!opts.pose;
    this.poseLandmarker = null;
    /** จุดที่อยากให้วาดเน้นบนภาพ เช่น คนที่หุ่นกำลังเดินไปหา: { x, y, size, label } */
    this.targetMarker = null;
    this.video = opts.video;
    this.canvas = opts.canvas || null;
    this.ctx = this.canvas ? this.canvas.getContext("2d") : null;
    this.settings = { ...DEFAULT_SETTINGS, ...(opts.settings || {}) };
    this.paths = { ...DEFAULT_PATHS, ...(opts.paths || {}) };
    this._customPaths = !!opts.paths;
    this.source = ""; // ไฟล์ AI มาจาก "ในเครื่อง" หรือ "อินเทอร์เน็ต"
    this.deviceId = opts.deviceId || null;
    this.globalEvents = opts.globalEvents !== false;

    this.recognizer = null;
    this.stream = null;
    this.running = false;
    this.delegate = "";
    this.fps = 0;

    this._mp = null;
    this._drawer = null;
    this._raf = 0;
    this._lastVideoTime = -1;
    this._lastFrameAt = 0;
    this._loadingModel = null;
    this._resetTimers();
    this._applyMirror();
  }

  // ================= ใช้งานจากภายนอก =================

  /** เริ่มทำงาน: โหลด AI (ครั้งแรกครั้งเดียว) → เปิดกล้อง → วนวิเคราะห์ทุกเฟรม */
  async start() {
    if (this.running) return;
    try {
      if (!window.isSecureContext) {
        throw new Error("เบราว์เซอร์ให้ใช้กล้องเฉพาะเว็บที่เปิดผ่าน http://localhost หรือ https:// เท่านั้น");
      }
      this._status("กำลังโหลดโมเดล AI (ครั้งแรกอาจใช้ 5-20 วินาที)...", "loading");
      await this._ensureModel();
      this._status("กำลังเปิดกล้อง...", "loading");
      await this._openCamera();
      this.running = true;
      this._resetTimers();
      this._lastVideoTime = -1;
      this._loop();
      this._status(`พร้อมทำงาน (AI ใช้ ${this.delegate}${this.source ? " · ไฟล์ AI " + this.source : ""})`, "ok");
    } catch (err) {
      this._closeCamera();
      const text = err && err.name ? cameraErrorText(err) : (err && err.message) || String(err);
      this._status(text, "error");
      throw err;
    }
  }

  /** หยุดทำงานและปิดกล้อง (ไฟกล้องดับ) — โมเดลยังอยู่ในหน่วยความจำ เปิดใหม่ได้เร็ว */
  stop() {
    this.running = false;
    cancelAnimationFrame(this._raf);
    this._closeCamera();
    if (this.ctx) this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this._resetTimers();
    this._status("หยุดแล้ว", "idle");
  }

  /** ปิดทุกอย่างรวมถึงโมเดล (ใช้ตอนออกจากหน้าเว็บถาวร) */
  destroy() {
    this.stop();
    if (this.recognizer) this.recognizer.close();
    if (this.poseLandmarker) this.poseLandmarker.close();
    this.recognizer = null;
    this.poseLandmarker = null;
  }

  /** เปลี่ยนกล้อง เช่นตอนเสียบกล้อง USB */
  async setCamera(deviceId) {
    this.deviceId = deviceId || null;
    if (this.running) {
      this.stop();
      await this.start();
    }
  }

  /** รหัสกล้องที่กำลังใช้อยู่ */
  currentDeviceId() {
    const track = this.stream && this.stream.getVideoTracks()[0];
    return track ? track.getSettings().deviceId : this.deviceId;
  }

  /** เปลี่ยนค่าปรับจูนระหว่างทำงานได้เลย */
  updateSettings(partial) {
    const before = { ...this.settings };
    Object.assign(this.settings, partial);
    this._applyMirror();
    if (!this.recognizer) return;
    // 2 ค่านี้อยู่ในตัวโมเดล ต้องส่งเข้าไปตั้งใหม่ในโมเดลด้วย
    const opts = {};
    if (this.settings.numHands !== before.numHands) opts.numHands = this.settings.numHands;
    if (this.settings.minHandDetection !== before.minHandDetection) {
      opts.minHandDetectionConfidence = this.settings.minHandDetection;
    }
    if (Object.keys(opts).length) this.recognizer.setOptions(opts).catch(console.error);
    if (this.poseLandmarker && this.settings.numPoses !== before.numPoses) {
      this.poseLandmarker.setOptions({ numPoses: this.settings.numPoses }).catch(console.error);
    }
  }

  /** รายชื่อกล้องทั้งหมดในเครื่อง (ชื่อกล้องจะขึ้นหลังจากอนุญาตใช้กล้องแล้ว) */
  static async listCameras() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "videoinput");
  }

  // ================= ภายใน: โหลดโมเดล / เปิดกล้อง =================

  async _ensureModel() {
    if (this.recognizer) return;
    if (!this._loadingModel) this._loadingModel = this._createRecognizer();
    try {
      await this._loadingModel;
    } finally {
      this._loadingModel = null;
    }
  }

  async _createRecognizer() {
    if (!this._customPaths) {
      const local = await localFilesReady();
      if (local) this.paths = { ...LOCAL_PATHS };
      this.source = local ? "ในเครื่อง" : "อินเทอร์เน็ต";
    }
    const mp = await import(this.paths.lib);
    this._mp = mp;
    const fileset = await mp.FilesetResolver.forVisionTasks(this.paths.wasm);
    const options = (delegate) => ({
      baseOptions: { modelAssetPath: this.paths.model, delegate },
      runningMode: "VIDEO", // โหมดวิดีโอ: AI จำตำแหน่งมือจากเฟรมก่อนหน้า ทำให้เร็วและนิ่งขึ้น
      numHands: this.settings.numHands,
      minHandDetectionConfidence: this.settings.minHandDetection,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    try {
      // ลองใช้การ์ดจอ (GPU) ก่อน เร็วกว่า — ถ้าเครื่องไม่รองรับค่อยใช้ CPU
      this.recognizer = await mp.GestureRecognizer.createFromOptions(fileset, options("GPU"));
      this.delegate = "GPU";
    } catch (e) {
      console.warn("ใช้ GPU ไม่ได้ สลับไปใช้ CPU", e);
      this.recognizer = await mp.GestureRecognizer.createFromOptions(fileset, options("CPU"));
      this.delegate = "CPU";
    }
    if (this.usePose) {
      // โมเดลที่ 2: หาจุดบนร่างกาย 33 จุด (ไหล่ ข้อมือ สะโพก ...) เห็นคนได้ไกลกว่าโมเดลมือ
      this.poseLandmarker = await mp.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: this.paths.poseModel, delegate: this.delegate },
        runningMode: "VIDEO",
        numPoses: this.settings.numPoses,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    }
    if (this.ctx) this._drawer = new mp.DrawingUtils(this.ctx);
  }

  async _openCamera() {
    const video = {
      width: { ideal: 1280 }, // ภาพยิ่งละเอียด ยิ่งเห็นมือคนที่ยืนไกลได้
      height: { ideal: 720 },
    };
    if (this.deviceId) video.deviceId = { exact: this.deviceId };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (err) {
      // กล้องที่จำไว้ถูกถอดออกไปแล้ว → ใช้กล้องหลักแทน
      if (err.name === "OverconstrainedError" || (err.name === "NotFoundError" && this.deviceId)) {
        this.deviceId = null;
        delete video.deviceId;
        this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      } else {
        throw err;
      }
    }
    const v = this.video;
    v.muted = true;
    v.playsInline = true;
    v.srcObject = this.stream;
    if (v.readyState < 1) {
      await new Promise((resolve) => v.addEventListener("loadedmetadata", resolve, { once: true }));
    }
    await v.play();
    if (this.canvas) {
      this.canvas.width = v.videoWidth;
      this.canvas.height = v.videoHeight;
    }
  }

  _closeCamera() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  _applyMirror() {
    const t = this.settings.mirror ? "scaleX(-1)" : "";
    this.video.style.transform = t;
    if (this.canvas) this.canvas.style.transform = t;
  }

  // ================= ภายใน: วนวิเคราะห์ทีละเฟรม =================

  _loop = () => {
    if (!this.running) return;
    const v = this.video;
    // วิเคราะห์เฉพาะตอนที่กล้องส่งภาพใหม่มาเท่านั้น (ไม่ทำซ้ำภาพเดิม)
    if (v.readyState >= 2 && v.currentTime !== this._lastVideoTime) {
      this._lastVideoTime = v.currentTime;
      const now = performance.now();
      try {
        const result = this.recognizer.recognizeForVideo(v, now);
        const poseResult = this.poseLandmarker ? this.poseLandmarker.detectForVideo(v, now) : null;
        this._process(result, now, poseResult);
      } catch (err) {
        console.error("AI วิเคราะห์ภาพไม่สำเร็จ", err);
      }
    }
    this._raf = requestAnimationFrame(this._loop);
  };

  _resetTimers() {
    this._callTimer = { since: null, last: 0, fired: false };
    this._fistTimer = { since: null, last: 0, fired: false };
    this._cooldownUntil = 0;
    this._lastCallAt = -Infinity;
    this._lastStopAt = -Infinity;
  }

  /**
   * จับเวลาว่าท่ายังค้างอยู่นานแค่ไหน
   * เหมือนกดปุ่มค้าง: ปล่อยมือ (นานกว่า graceMs) = เริ่มนับใหม่
   */
  _hold(timer, active, now, needMs) {
    if (active) {
      if (timer.since === null) timer.since = now;
      timer.last = now;
    } else if (timer.since !== null && now - timer.last > this.settings.graceMs) {
      timer.since = null;
      timer.fired = false; // ลดมือลงแล้ว → ครั้งหน้ายกใหม่ เรียกได้อีก
    }
    const held = timer.since === null ? 0 : now - timer.since;
    return {
      held,
      progress: Math.min(1, held / needMs),
      ready: active && held >= needMs && !timer.fired,
    };
  }

  /** สรุปข้อมูลของมือ 1 ข้างจากจุด 21 จุด */
  _describeHand(landmarks, gesture) {
    const s = this.settings;
    const W = this.video.videoWidth || 1;
    const H = this.video.videoHeight || 1;

    // จุดกึ่งกลางมือ = ค่าเฉลี่ยของ 21 จุด (x, y อยู่ในช่วง 0-1)
    let sx = 0;
    let sy = 0;
    for (const p of landmarks) {
      sx += p.x;
      sy += p.y;
    }
    const x = sx / landmarks.length;
    const y = sy / landmarks.length;

    const wrist = landmarks[WRIST];
    const mcp = landmarks[MIDDLE_MCP];

    // ขนาดฝ่ามือ = ระยะข้อมือ → โคนนิ้วกลาง (เทียบกับความสูงภาพ) ใช้เดาว่าคนอยู่ใกล้/ไกล
    const palmSize = Math.hypot((mcp.x - wrist.x) * W, (mcp.y - wrist.y) * H) / H;

    // y ในภาพ: ยิ่งน้อยยิ่งอยู่สูง → โคนนิ้วกลางสูงกว่าข้อมือ = มือตั้งขึ้น
    const fingersUp = mcp.y < wrist.y;
    const raised = fingersUp && wrist.y < s.raiseLine;

    // ทิศจากมุมมองหุ่นยนต์ (ภาพดิบจากกล้อง: ซ้ายของภาพ = ซ้ายของหุ่น)
    const rx = s.flipDirection ? 1 - x : x;
    const half = s.centerZone / 2;
    const direction = rx < 0.5 - half ? "left" : rx > 0.5 + half ? "right" : "center";
    const offset = (rx - 0.5) * 2; // -1 = ซ้ายสุด, 0 = ตรงกลาง, +1 = ขวาสุด

    const distance = palmSize >= s.nearPalm ? "near" : palmSize <= s.farPalm ? "far" : "mid";

    const name = (gesture && gesture.categoryName) || "None";
    return {
      gesture: name,
      gestureTh: GESTURE_TH[name] || name,
      score: (gesture && gesture.score) || 0,
      x,
      y,
      palmSize,
      fingersUp,
      raised,
      direction,
      directionTh: DIRECTION_TH[direction],
      offset,
      distance,
      distanceTh: DISTANCE_TH[distance],
      landmarks,
    };
  }

  /** สรุปข้อมูลของคน 1 คนจากจุด 33 จุดของ Pose */
  _describePerson(landmarks) {
    const s = this.settings;
    const W = this.video.videoWidth || 1;
    const H = this.video.videoHeight || 1;
    const vis = (p) => (typeof p.visibility === "number" ? p.visibility : 1);
    const ls = landmarks[L_SHOULDER];
    const rs = landmarks[R_SHOULDER];
    const lw = landmarks[L_WRIST];
    const rw = landmarks[R_WRIST];

    // ตำแหน่งคน = จุดกึ่งกลางระหว่างไหล่ 2 ข้าง
    const x = (ls.x + rs.x) / 2;
    const y = (ls.y + rs.y) / 2;
    // ความกว้างไหล่ เทียบกับความกว้างภาพ (0.3 = ไหล่กว้าง 30% ของภาพ) ยิ่งกว้าง = ยิ่งใกล้
    const size = Math.hypot((ls.x - rs.x) * W, (ls.y - rs.y) * H) / W;
    const visibility = Math.min(vis(ls), vis(rs));
    // ยกมือ = ข้อมืออยู่สูงกว่าไหล่ข้างเดียวกัน (ใช้ได้แม้คนยืนไกลจนโมเดลมือมองไม่เห็น)
    const raisedHand = (vis(lw) > 0.5 && lw.y < ls.y) || (vis(rw) > 0.5 && rw.y < rs.y);

    const rx = s.flipDirection ? 1 - x : x;
    const half = s.centerZone / 2;
    const direction = rx < 0.5 - half ? "left" : rx > 0.5 + half ? "right" : "center";
    return {
      x,
      y,
      size,
      visibility,
      raisedHand,
      direction,
      directionTh: DIRECTION_TH[direction],
      offset: (rx - 0.5) * 2,
      wrists: [
        { x: lw.x, y: lw.y, v: vis(lw) },
        { x: rw.x, y: rw.y, v: vis(rw) },
      ],
      landmarks,
    };
  }

  /** หาว่ามือที่เรียกเป็นของคนไหน: เทียบกับข้อมือของแต่ละคน เอาคนที่ข้อมืออยู่ใกล้มือนั้นที่สุด */
  _matchPerson(hand, people) {
    if (!hand || !people.length) return null;
    const aspect = (this.video.videoWidth || 1) / (this.video.videoHeight || 1);
    let best = null;
    let bestD = Infinity;
    for (const p of people) {
      for (const w of p.wrists) {
        if (w.v < 0.3) continue;
        const d = Math.hypot((w.x - hand.x) * aspect, w.y - hand.y);
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
    }
    if (best && bestD < 0.25) return best;
    // หาข้อมือไม่เจอ → เอาคนที่ยืนตรงกับมือในแนวนอนมากที่สุด
    let near = null;
    for (const p of people) {
      if (!near || Math.abs(p.x - hand.x) < Math.abs(near.x - hand.x)) near = p;
    }
    return near && Math.abs(near.x - hand.x) < 0.2 ? near : null;
  }

  /** หัวใจของระบบ: กฎตัดสินว่า "มีคนเรียก" หรือ "สั่งหยุด" */
  _process(result, now, poseResult = null) {
    const s = this.settings;
    const hands = result.landmarks.map((lm, i) => this._describeHand(lm, result.gestures[i] && result.gestures[i][0]));
    const people = poseResult ? poseResult.landmarks.map((lm) => this._describePerson(lm)) : [];

    // กฎ "เรียก": แบมือ + AI มั่นใจพอ + (ยกมือสูง ถ้าเปิดตัวเลือกไว้)
    const isCall = (h) => h.gesture === "Open_Palm" && h.score >= s.minScore && (!s.requireRaised || h.raised);
    // กฎ "หยุด": กำมือ + AI มั่นใจพอ
    const isFist = (h) => h.gesture === "Closed_Fist" && h.score >= s.minScore;
    // ถ้าหลายคนเรียกพร้อมกัน เลือกคนที่อยู่ใกล้สุด (ฝ่ามือใหญ่สุดในภาพ)
    const closestFirst = (a, b) => b.palmSize - a.palmSize;

    const target = hands.filter(isCall).sort(closestFirst)[0] || null;
    const fist = hands.filter(isFist).sort(closestFirst)[0] || null;

    const call = this._hold(this._callTimer, !!target, now, s.holdMs);
    const stop = this._hold(this._fistTimer, !!fist, now, s.fistHoldMs);

    if (call.ready && now >= this._cooldownUntil) {
      this._callTimer.fired = true; // ยกค้างไว้ก็นับครั้งเดียว
      this._cooldownUntil = now + s.cooldownMs;
      this._lastCallAt = now;
      const caller = this._matchPerson(target, people);
      this._emit("call", { ...this._publicHand(target), caller: this._publicHand(caller) }, true);
    }
    if (stop.ready) {
      this._fistTimer.fired = true;
      this._lastStopAt = now;
      this._emit("stop", this._publicHand(fist), true);
    }

    // ความเร็ว (เฟรมต่อวินาที) แบบเฉลี่ยให้ตัวเลขไม่กระโดด
    if (this._lastFrameAt) {
      const inst = 1000 / Math.max(1, now - this._lastFrameAt);
      this.fps = this.fps ? this.fps * 0.9 + inst * 0.1 : inst;
    }
    this._lastFrameAt = now;

    let state = hands.length ? "hand" : "no-hand";
    if (target && !this._callTimer.fired) state = now < this._cooldownUntil ? "cooldown" : "holding";
    if (now - this._lastCallAt < 1500) state = "called";
    if (now - this._lastStopAt < 1500) state = "stopped";

    this._draw(hands, target, call.progress, people);

    this._emit("frame", {
      state, // no-hand | hand | holding | cooldown | called | stopped
      hands: hands.map((h) => this._publicHand(h)),
      people: people.map((p) => this._publicHand(p)), // [] ถ้าไม่ได้เปิด pose
      hasPose: !!this.poseLandmarker,
      time: now,
      target: this._publicHand(target),
      callProgress: call.progress,
      stopProgress: stop.progress,
      cooldownLeft: Math.max(0, this._cooldownUntil - now),
      fps: this.fps,
      delegate: this.delegate,
    });
  }

  _publicHand(h) {
    if (!h) return null;
    const { landmarks, ...rest } = h; // ไม่ส่งจุด 21 จุดออกไป ให้ข้อมูลเบา
    return rest;
  }

  _emit(type, detail, alsoWindow = false) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
    if (alsoWindow && this.globalEvents) {
      window.dispatchEvent(new CustomEvent(`robot:${type}`, { detail }));
    }
  }

  _status(text, level) {
    this._emit("status", { text, level });
  }

  // ================= ภายใน: วาดภาพทับกล้อง =================

  _draw(hands, target, progress, people = []) {
    const ctx = this.ctx;
    if (!ctx || !this._drawer) return;
    const s = this.settings;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);

    // โครงร่างคน (สีฟ้าจาง ๆ) — มีเฉพาะตอนเปิด pose
    if (people.length) {
      const poseLines = this._mp.PoseLandmarker.POSE_CONNECTIONS;
      for (const p of people) {
        this._drawer.drawConnectors(p.landmarks, poseLines, { color: "rgba(56,189,248,0.55)", lineWidth: 3 });
      }
    }

    // เป้าหมายที่หุ่นกำลังไปหา (หน้า robot.html เป็นคนกำหนด)
    const m = this.targetMarker;
    if (m) {
      const mx = m.x * W;
      const my = (m.y == null ? 0.4 : m.y) * H;
      const r = Math.max(30, (m.size || 0.1) * W * 0.7);
      ctx.save();
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 5;
      ctx.strokeRect(mx - r, my - r * 0.6, r * 2, r * 2.4);
      ctx.setLineDash([12, 10]);
      ctx.beginPath();
      ctx.moveTo(mx, 0);
      ctx.lineTo(mx, H);
      ctx.stroke();
      ctx.restore();
      if (m.label) this._text(m.label, mx, my - r * 0.6 - 10, "#f59e0b");
    }

    // เส้นแบ่งโซน ซ้าย | ตรงหน้า | ขวา
    const half = s.centerZone / 2;
    ctx.save();
    ctx.setLineDash([10, 10]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    for (const zx of [0.5 - half, 0.5 + half]) {
      ctx.beginPath();
      ctx.moveTo(zx * W, 0);
      ctx.lineTo(zx * W, H);
      ctx.stroke();
    }
    // เส้นยกมือ
    if (s.requireRaised) {
      ctx.strokeStyle = "rgba(250,204,21,0.9)";
      ctx.beginPath();
      ctx.moveTo(0, s.raiseLine * H);
      ctx.lineTo(W, s.raiseLine * H);
      ctx.stroke();
    }
    ctx.restore();

    const rawX = (rx) => (s.flipDirection ? 1 - rx : rx) * W;
    const small = Math.max(12, Math.round(Math.min(W, H) / 34));
    this._text(DIRECTION_TH.left, rawX(0.25), small + 14, "rgba(255,255,255,0.7)", small);
    this._text(DIRECTION_TH.center, rawX(0.5), small + 14, "rgba(255,255,255,0.7)", small);
    this._text(DIRECTION_TH.right, rawX(0.75), small + 14, "rgba(255,255,255,0.7)", small);
    if (s.requireRaised) {
      this._text("เส้นยกมือ: ข้อมือต้องสูงกว่านี้", W / 2, s.raiseLine * H - 8, "#facc15", small);
    }

    const connections = this._mp.GestureRecognizer.HAND_CONNECTIONS;
    for (const h of hands) {
      const color =
        h.gesture === "Open_Palm" ? (h === target ? "#22c55e" : "#86efac") : h.gesture === "Closed_Fist" ? "#ef4444" : "#a3a3a3";
      this._drawer.drawConnectors(h.landmarks, connections, { color, lineWidth: 4 });
      this._drawer.drawLandmarks(h.landmarks, { color: "#ffffff", fillColor: color, lineWidth: 1, radius: 4 });

      let top = 1;
      for (const p of h.landmarks) top = Math.min(top, p.y);
      this._text(`${h.gestureTh} ${Math.round(h.score * 100)}%`, h.x * W, top * H - 12, color);
      if (s.requireRaised && h.gesture === "Open_Palm" && !h.raised) {
        this._text("ยกให้สูงกว่าเส้นเหลือง", h.x * W, top * H - 12 - Math.round(Math.min(W, H) / 20), "#facc15", small);
      }
    }

    // วงแหวนนับเวลาแบมือค้าง (ครบวง = เรียก)
    if (target && progress > 0) {
      const cx = target.x * W;
      const cy = target.y * H;
      const r = target.palmSize * H * 1.3 + 24;
      ctx.save();
      ctx.lineWidth = 8;
      ctx.strokeStyle = "rgba(255,255,255,0.25)";
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "#22c55e";
      ctx.beginPath();
      ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** เขียนตัวหนังสือบนภาพ — ถ้าแสดงแบบกระจก ต้องกลับตัวหนังสืออีกรอบไม่งั้นจะอ่านกลับด้าน */
  _text(str, px, py, color = "#fff", size) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const fontSize = size || Math.max(14, Math.round(Math.min(W, this.canvas.height) / 26));
    ctx.save();
    ctx.font = `600 ${fontSize}px "Leelawadee UI", "Sarabun", "Noto Sans Thai", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    let x = px;
    if (this.settings.mirror) {
      ctx.setTransform(-1, 0, 0, 1, W, 0);
      x = W - px;
    }
    const w = ctx.measureText(str).width;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(x - w / 2 - 8, py - fontSize - 6, w + 16, fontSize + 12);
    ctx.fillStyle = color;
    ctx.fillText(str, x, py);
    ctx.restore();
  }
}
