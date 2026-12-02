/**
 * robot-link.js — ส่งคำสั่งจากเว็บ (PC) ไปให้ ESP32 ที่คุมมอเตอร์
 * ------------------------------------------------------------------
 * รองรับ 2 ทาง:
 *   1) สาย USB  → Web Serial (ใช้ได้ใน Chrome / Edge บนคอมพิวเตอร์)
 *   2) WiFi     → WebSocket (ESP32 เปิด WebSocket server ไว้ เช่น ws://192.168.4.1:81)
 *
 * ภาษาที่คุยกับ ESP32 (โปรโตคอล) — ข้อความ 1 บรรทัด ลงท้ายด้วย \n
 *   M <ซ้าย> <ขวา>   ตั้งความเร็วล้อซ้าย/ขวา -100 ถึง 100 (%)   เช่น "M 40 25"
 *   S                หยุดทันที
 *   P                ถามว่ายังอยู่ไหม (ESP32 ตอบ "OK")
 * กติกาความปลอดภัยฝั่ง ESP32: ถ้าไม่ได้รับข้อความเกิน 500 ms → หยุดมอเตอร์เอง
 * (เว็บจึงส่งคำสั่งซ้ำ 10 ครั้งต่อวินาทีตลอดเวลา เหมือน "ชีพจร")
 */

export class RobotLink extends EventTarget {
  constructor() {
    super();
    this.kind = "none"; // none | serial | websocket
    this.status = "disconnected"; // disconnected | connecting | connected
    this.sent = 0;
    this.lastSent = "";
    this.lastReceived = "";
    this._ws = null;
    this._wsUrl = "";
    this._wantWs = false;
    this._port = null;
    this._writer = null;
    this._reader = null;
    this._readClosed = null;
    this._writing = false;
    this._enc = new TextEncoder();
  }

  get connected() {
    return this.status === "connected";
  }

  // ================= คำสั่ง =================

  sendMotors(left, right) {
    return this._sendLine(`M ${Math.round(left)} ${Math.round(right)}`);
  }

  sendStop() {
    return this._sendLine("S");
  }

  ping() {
    return this._sendLine("P");
  }

  // ================= WiFi (WebSocket) =================

  connectWebSocket(url) {
    this.disconnect();
    this.kind = "websocket";
    this._wsUrl = url;
    this._wantWs = true;
    this._openWs();
  }

  _openWs() {
    if (!this._wantWs) return;
    this._setStatus("connecting", `กำลังต่อ ${this._wsUrl}`);
    let ws;
    try {
      ws = new WebSocket(this._wsUrl);
    } catch (err) {
      this._setStatus("disconnected", "ที่อยู่ไม่ถูกต้อง: " + err.message);
      this._wantWs = false;
      return;
    }
    this._ws = ws;
    ws.onopen = () => this._setStatus("connected", `ต่อ WiFi สำเร็จ (${this._wsUrl})`);
    ws.onmessage = (e) => this._received(String(e.data));
    ws.onclose = () => {
      if (this._ws !== ws) return;
      this._ws = null;
      if (this._wantWs) {
        this._setStatus("connecting", "หลุด — กำลังต่อใหม่...");
        setTimeout(() => this._openWs(), 1500); // หลุดแล้วต่อใหม่เอง
      } else {
        this._setStatus("disconnected", "ตัดการเชื่อมต่อแล้ว");
      }
    };
  }

  // ================= สาย USB (Web Serial) =================

  /** ต้องเรียกจากการกดปุ่มเท่านั้น (เบราว์เซอร์บังคับ) ครั้งแรกจะมีหน้าต่างให้เลือกพอร์ต */
  async connectSerial(baudRate = 115200) {
    if (!("serial" in navigator)) {
      throw new Error("เบราว์เซอร์นี้ไม่รองรับสาย USB (Web Serial) — ใช้ Chrome หรือ Edge บนคอมพิวเตอร์");
    }
    this.disconnect();
    this.kind = "serial";
    this._setStatus("connecting", "เลือกพอร์ตของ ESP32...");
    let port;
    try {
      port = await navigator.serial.requestPort();
    } catch (err) {
      this._setStatus("disconnected", "ยังไม่ได้เลือกพอร์ต");
      throw err;
    }
    await this._openSerial(port, baudRate);
  }

  /** ต่อพอร์ตที่เคยอนุญาตไว้แล้วอัตโนมัติ (ไม่ต้องกดเลือกใหม่) */
  async reconnectSerial(baudRate = 115200) {
    if (!("serial" in navigator)) return false;
    const ports = await navigator.serial.getPorts();
    if (!ports.length) return false;
    this.disconnect();
    this.kind = "serial";
    await this._openSerial(ports[0], baudRate);
    return true;
  }

  async _openSerial(port, baudRate) {
    try {
      await port.open({ baudRate });
    } catch (err) {
      this._setStatus("disconnected", "เปิดพอร์ตไม่ได้ (ปิด Serial Monitor ของ Arduino IDE ก่อน): " + err.message);
      throw err;
    }
    this._port = port;
    this._writer = port.writable.getWriter();
    const decoder = new TextDecoderStream();
    this._readClosed = port.readable.pipeTo(decoder.writable).catch(() => {});
    this._reader = decoder.readable.getReader();
    this._readLoop(this._reader);
    navigator.serial.addEventListener("disconnect", this._onUnplug);
    this._setStatus("connected", "ต่อสาย USB สำเร็จ");
  }

  _onUnplug = (e) => {
    if (e.target === this._port) {
      this._closeSerial();
      this._setStatus("disconnected", "สาย USB หลุด");
    }
  };

  async _readLoop(reader) {
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) this._received(line);
        }
      }
    } catch {
      /* พอร์ตถูกปิด */
    }
  }

  async _closeSerial() {
    const port = this._port;
    this._port = null;
    navigator.serial && navigator.serial.removeEventListener("disconnect", this._onUnplug);
    try {
      if (this._reader) await this._reader.cancel();
    } catch {}
    if (this._readClosed) await this._readClosed;
    try {
      if (this._writer) this._writer.releaseLock();
    } catch {}
    this._reader = this._writer = this._readClosed = null;
    try {
      if (port) await port.close();
    } catch {}
  }

  // ================= ทั่วไป =================

  disconnect() {
    this._wantWs = false;
    if (this._ws) {
      const ws = this._ws;
      this._ws = null;
      try {
        ws.close();
      } catch {}
    }
    if (this._port) this._closeSerial();
    if (this.status !== "disconnected") this._setStatus("disconnected", "ตัดการเชื่อมต่อแล้ว");
    this.kind = "none";
  }

  async _sendLine(line) {
    this.lastSent = line;
    if (this.kind === "websocket" && this._ws && this._ws.readyState === WebSocket.OPEN) {
      this._ws.send(line + "\n");
      this.sent++;
      return true;
    }
    if (this.kind === "serial" && this._writer) {
      if (this._writing) return false; // คำสั่งก่อนหน้ายังส่งไม่เสร็จ ข้ามไป (อีก 0.1 วิ ส่งใหม่อยู่แล้ว)
      this._writing = true;
      try {
        await this._writer.write(this._enc.encode(line + "\n"));
        this.sent++;
        return true;
      } catch {
        return false;
      } finally {
        this._writing = false;
      }
    }
    return false;
  }

  _received(line) {
    this.lastReceived = line.trim();
    this.dispatchEvent(new CustomEvent("message", { detail: this.lastReceived }));
  }

  _setStatus(status, text) {
    this.status = status;
    this.dispatchEvent(new CustomEvent("status", { detail: { status, text, kind: this.kind } }));
  }
}
