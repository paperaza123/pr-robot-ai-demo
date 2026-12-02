/**
 * app-shell.js — ใช้ตอนเปิดผ่าน "เปิดแบบเว็บ.bat" เท่านั้น
 * บอกตัวเปิดโปรแกรม (tools/launcher.py) ว่าหน้าต่างยังเปิดอยู่ ทุก 5 วินาที
 * ปิดหน้าต่าง → ตัวเปิดโปรแกรมไม่ได้ยินอีก → ปิดเซิร์ฟเวอร์ตามเอง ไม่มีโปรแกรมค้างในเครื่อง
 * (บอกด้วยว่าหน้าต่างถูกย่อ/บังอยู่ไหม เพราะตอนนั้นเบราว์เซอร์จะส่งสัญญาณช้าลง)
 * ถ้าเปิดจากเว็บไซต์ (เช่น GitHub Pages) ไฟล์นี้จะไม่ทำอะไรเลย
 */
const viaLauncher = ["localhost", "127.0.0.1"].includes(location.hostname);

if (viaLauncher) {
  let active = true;
  const ping = () => fetch("/__alive?" + (document.hidden ? "hidden" : "visible"), { cache: "no-store" });

  const stillOpen = async () => {
    try {
      const r = await ping();
      if (r.status !== 204) {
        active = false; // เซิร์ฟเวอร์นี้ไม่ใช่ตัวเปิดโปรแกรม → เลิกส่ง
        return;
      }
    } catch {
      /* สะดุดชั่วคราว ลองใหม่รอบหน้า */
    }
    setTimeout(stillOpen, 5000);
  };
  stillOpen();

  document.addEventListener("visibilitychange", () => {
    if (active) ping().catch(() => {});
  });

  addEventListener("pagehide", () => {
    try {
      if (active) navigator.sendBeacon("/__bye"); // บอกลาทันทีตอนปิด (ถ้าเบราว์เซอร์ส่งทัน)
    } catch {}
  });
}
