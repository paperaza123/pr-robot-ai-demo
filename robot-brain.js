/**
 * robot-brain.js — "สมอง" ของหุ่นยนต์: มีคนเรียก → หันไปหา → เดินไปหา → ถึงแล้วหยุด
 * ------------------------------------------------------------------
 * รับข้อมูลจาก hand-detector.js (เหตุการณ์ call / stop / frame)
 * แล้วคำนวณว่า "ล้อซ้าย" กับ "ล้อขวา" ควรหมุนเร็วเท่าไร (-100 ถึง 100 %)
 *
 *   ค่าบวก = ล้อหมุนไปข้างหน้า, ค่าลบ = ถอยหลัง, 0 = หยุด
 *   ซ้าย 40, ขวา 40   → เดินตรง
 *   ซ้าย 20, ขวา 50   → เลี้ยวซ้ายขณะเดิน (ล้อขวาเร็วกว่า)
 *   ซ้าย -30, ขวา 30  → หมุนตัวอยู่กับที่ไปทางซ้าย
 *
 * ** สำคัญ: กล้องต้องติดอยู่บนตัวหุ่น หันไปทางเดียวกับหน้าหุ่น **
 *   เพราะเราใช้ "คนอยู่ซ้าย/ขวาของภาพ" แทน "คนอยู่ซ้าย/ขวาของหุ่น"
 */

/** ค่าปรับจูน (หน้า robot.html มีแถบเลื่อนให้ปรับ) */
export const BRAIN_DEFAULTS = {
  forwardSpeed: 40, // ความเร็วเดินหน้าสูงสุด (%)
  turnSpeed: 30, // ความเร็วเลี้ยว/หมุนตัวสูงสุด (%) — ตั้งสูงเกินไปหุ่นจะส่าย เพราะภาพกล้องช้ากว่าความจริง
  alignZone: 0.35, // คนเยื้องจากกลางภาพเกินนี้ = หมุนตัวอยู่กับที่อย่างเดียว ยังไม่เดิน
  arriveSize: 0.3, // ไหล่กว้างเกินนี้ (สัดส่วนของความกว้างภาพ) = ถึงแล้ว ≈ ห่างประมาณ 1 เมตร
  arrivePalm: 0.2, // ถ้าไม่มีโมเดลตัวคน ใช้ขนาดฝ่ามือแทน
  slowAt: 0.6, // เข้าใกล้ถึง 60% ของระยะ "ถึงแล้ว" → เริ่มชะลอ
  matchRange: 0.2, // เฟรมต่อเฟรม คนเดิมขยับในภาพได้ไม่เกินนี้ (กันไปตามคนอื่นแทน)
  lostMs: 1500, // มองไม่เห็นคนเรียกนานเกินนี้ = หาไม่เจอ → หยุด
  maxMissionMs: 20000, // เดินไปหาได้นานสุดเท่านี้ (กันหุ่นวิ่งไม่หยุด)
  arrivedHoldMs: 4000, // ถึงแล้ว หยุดรอทักทายนานเท่านี้ ก่อนกลับไปรอคนใหม่
  resetMs: 2000, // หลัง "หยุด" หรือ "หาไม่เจอ" รอเท่านี้ก่อนกลับไปรอคนเรียก
};

export const STATE_TH = {
  idle: "รอคนเรียก",
  turning: "กำลังหันไปหา",
  approach: "กำลังเดินไปหา",
  arrived: "ถึงแล้ว (หยุดทักทาย)",
  lost: "หาคนเรียกไม่เจอ",
  stopped: "หยุด",
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// ค่าเฉลี่ยแบบถ่วงน้ำหนัก: ให้ตัวเลขนิ่งขึ้น ไม่กระตุกตามภาพที่สั่นนิด ๆ
const smooth = (oldV, newV, k = 0.4) => (oldV == null ? newV : oldV * (1 - k) + newV * k);

export class RobotBrain extends EventTarget {
  constructor(settings = {}) {
    super();
    this.settings = { ...BRAIN_DEFAULTS, ...settings };
    this.state = "idle";
    this.target = null; // คนที่กำลังไปหา
    this.command = { left: 0, right: 0, state: "idle" };
    this._stateAt = performance.now();
    this._missionAt = 0;
  }

  updateSettings(partial) {
    Object.assign(this.settings, partial);
  }

  // ================= รับเหตุการณ์จากตัวตรวจจับ =================

  /** มีคนยกมือเรียก (detail จากเหตุการณ์ "call") */
  onCall(hand, now = performance.now()) {
    if (this.state !== "idle") return false; // กำลังไปหาคนอื่นอยู่ ไม่รับงานใหม่
    const p = hand.caller; // คนที่เป็นเจ้าของมือ (มีเมื่อเปิด pose)
    this.target = p
      ? { mode: "body", x: p.x, y: p.y, size: p.size, offset: p.offset, closeness: p.size / this.settings.arriveSize }
      : { mode: "hand", x: hand.x, y: hand.y, size: hand.palmSize, offset: hand.offset, closeness: hand.palmSize / this.settings.arrivePalm };
    this.target.seenAt = now;
    this._missionAt = now;
    this._set("turning", now, `มีคนเรียกทาง${hand.directionTh}`);
    return true;
  }

  /** มีคนกำมือ = สั่งหยุด */
  onStopGesture(now = performance.now()) {
    if (this.state === "idle") return;
    this._set("stopped", now, "มีคนกำมือสั่งหยุด");
  }

  /** ปุ่มหยุดฉุกเฉิน */
  emergencyStop(now = performance.now()) {
    this._set("stopped", now, "กดหยุดฉุกเฉิน");
    this._output(0, 0, now);
  }

  /** ทุกเฟรม: ตามตัวคน แล้วคำนวณความเร็วล้อ */
  onFrame(frame, now = performance.now()) {
    const s = this.settings;
    const inState = now - this._stateAt;
    let L = 0;
    let R = 0;

    if (this.state === "arrived" && inState > s.arrivedHoldMs) this._set("idle", now, "พร้อมรอคนใหม่");
    if ((this.state === "lost" || this.state === "stopped") && inState > s.resetMs) this._set("idle", now, "พร้อมรอคนใหม่");

    if (this.state === "turning" || this.state === "approach") {
      this._track(frame, now);
      const t = this.target;
      if (now - this._missionAt > s.maxMissionMs) {
        this._set("lost", now, "ใช้เวลานานเกินกำหนด");
      } else if (now - t.seenAt > s.lostMs) {
        this._set("lost", now, "มองไม่เห็นคนเรียก");
      } else if (t.closeness >= 1) {
        this._set("arrived", now, "ถึงตัวคนเรียกแล้ว");
      } else {
        const off = t.offset; // -1 = คนอยู่ซ้ายสุด, 0 = ตรงหน้า, +1 = ขวาสุด

        // ① เลี้ยว: ยิ่งคนเยื้องมาก ยิ่งเลี้ยวแรง (เหมือนหมุนพวงมาลัยมากตอนโค้งหักศอก น้อยตอนโค้งนิดเดียว)
        //    คนอยู่ขวา (off > 0) → ล้อซ้ายหมุนเร็วกว่าล้อขวา → หุ่นเบนไปทางขวา
        const turn = clamp((off / 0.5) * s.turnSpeed, -s.turnSpeed, s.turnSpeed);

        // ② เดิน: คนอยู่ตรงหน้า = เดินเต็มที่, ยิ่งเยื้องยิ่งเดินช้า, เยื้องเกิน alignZone = ไม่เดิน (หมุนอย่างเดียว)
        const align = clamp(1 - Math.abs(off) / s.alignZone, 0, 1);
        // ใกล้ถึงแล้วชะลอ (เหมือนรถเบรกก่อนถึงป้ายรถเมล์)
        const slow = t.closeness > s.slowAt ? 1 - 0.5 * ((t.closeness - s.slowAt) / (1 - s.slowAt)) : 1;
        const go = s.forwardSpeed * slow * align;

        L = go + turn;
        R = go - turn;

        // ป้ายบอกสถานะ (ไว้แสดงผลอย่างเดียว ไม่มีผลกับการคุมล้อ) — มีช่วงกันป้ายกระพริบ
        if (this.state === "turning" && align > 0.6) this._set("approach", now, "หันตรงแล้ว เดินไปหา");
        if (this.state === "approach" && align < 0.2) this._set("turning", now, "คนเยื้องมาก หมุนตัวหา");
      }
    }
    this._output(L, R, now);
    return this.command;
  }

  /** ตามคนเดิมจากเฟรมที่แล้ว: หาคนที่อยู่ใกล้ตำแหน่งเดิมที่สุด */
  _track(frame, now) {
    const s = this.settings;
    const t = this.target;
    const people = (frame.people || []).filter((p) => p.visibility >= 0.5);

    if (people.length) {
      let best = null;
      let bestD = Infinity;
      for (const p of people) {
        const d = Math.abs(p.x - t.x) + (t.mode === "body" ? 0.5 * Math.abs(p.size - t.size) : 0);
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
      if (best && Math.abs(best.x - t.x) < s.matchRange) {
        if (t.mode !== "body") t.size = null; // เปลี่ยนจากตามมือ → ตามตัว
        t.mode = "body";
        t.x = best.x;
        t.y = best.y;
        t.size = smooth(t.size, best.size);
        t.offset = smooth(t.offset, best.offset);
        t.closeness = t.size / s.arriveSize;
        t.seenAt = now;
        return;
      }
    }

    // ไม่มีโมเดลตัวคน (หรือยังหาตัวไม่เจอ) → ตามมือที่ยังแบอยู่แทน
    if (t.mode === "hand") {
      let best = null;
      for (const h of frame.hands || []) {
        if (h.gesture !== "Open_Palm") continue;
        if (!best || Math.abs(h.x - t.x) < Math.abs(best.x - t.x)) best = h;
      }
      if (best && Math.abs(best.x - t.x) < s.matchRange) {
        t.x = best.x;
        t.y = best.y;
        t.size = smooth(t.size, best.palmSize);
        t.offset = smooth(t.offset, best.offset);
        t.closeness = t.size / s.arrivePalm;
        t.seenAt = now;
      }
    }
  }

  _output(L, R, now) {
    this.command = {
      left: Math.round(clamp(L, -100, 100)),
      right: Math.round(clamp(R, -100, 100)),
      state: this.state,
      time: now,
    };
    this.dispatchEvent(new CustomEvent("command", { detail: this.command }));
  }

  _set(state, now, reason = "") {
    if (state === this.state) return;
    const from = this.state;
    this.state = state;
    this._stateAt = now;
    if (state === "idle" || state === "stopped" || state === "lost") this.target = null;
    this.dispatchEvent(new CustomEvent("state", { detail: { from, state, reason, stateTh: STATE_TH[state] } }));
  }
}
