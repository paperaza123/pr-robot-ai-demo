/**
 * app-shell.js — ใช้ตอนเปิดผ่าน "เปิดแบบเว็บ.bat"
 * บอกตัวเปิดโปรแกรม (tools/launcher.py) ว่าหน้าต่างยังเปิดอยู่ ทุก 5 วินาที
 * ปิดหน้าต่าง → ตัวเปิดโปรแกรมไม่ได้ยินอีก → ปิดเซิร์ฟเวอร์ตามเอง ไม่มีโปรแกรมค้างในเครื่อง
 * (บอกด้วยว่าหน้าต่างถูกย่อ/บังอยู่ไหม เพราะตอนนั้นเบราว์เซอร์จะส่งสัญญาณช้าลง)
 */
const ping = () => fetch("/__alive?" + (document.hidden ? "hidden" : "visible"), { cache: "no-store" });

async function stillOpen() {
  try {
    const r = await ping();
    if (r.status !== 204) return; // ไม่ได้เปิดผ่านตัวเปิดโปรแกรม → ไม่ต้องส่ง
  } catch {
    /* สะดุดชั่วคราว ลองใหม่รอบหน้า */
  }
  setTimeout(stillOpen, 5000);
}
stillOpen();

document.addEventListener("visibilitychange", () => ping().catch(() => {}));

addEventListener("pagehide", () => {
  try {
    navigator.sendBeacon("/__bye"); // บอกลาทันทีตอนปิด (ถ้าเบราว์เซอร์ส่งทัน)
  } catch {}
});
