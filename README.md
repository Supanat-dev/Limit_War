# Math Action-Strategy — Limit Battle

เกมมัลติเพลเยอร์เรียลไทม์ ผสม Tower Defense + Battle Royale ตอบโจทย์ "ลิมิตของฟังก์ชัน" เพื่อสะสมเหรียญ แล้วซื้อยูนิต/สกิลบุกฐานคู่แข่ง

## Tech Stack
- **Backend:** Node.js + Express + Socket.io (Server-Authoritative, ไม่มี Database — เก็บสถานะห้องใน memory ทั้งหมด)
- **Frontend:** Vanilla JavaScript + Three.js (3D Open Arena, กล้อง Isometric) + KaTeX + CSS3 (Pure White Theme, Mobile-First)
- **Sync:** Event-Driven — เซิร์ฟเวอร์จำลองสนามบนระนาบ XZ ที่ tick 250ms แล้วส่ง trigger event (`unit:spawn`, `unit:aggro`, `combat:start`, `base:hp`, ฯลฯ) พร้อม position sync แบบย่อ ฝั่ง client จำลองการเคลื่อนที่ลื่น ๆ ระหว่าง tick เอง ไม่สตรีมพิกัดทุกเฟรม

## 3D Arena
- สนามเปิดแบบไร้เลน (Gridless) — Team Mode ฐานอยู่สองฝั่ง / Solo ฐานทุกคนเรียงเป็นวงกลม
- **Aggro Tracking:** ยูนิตทุกตัวมีรัศมีตรวจจับ ถ้าศัตรูเข้ามาใกล้จะเลี้ยวเข้าไล่ล่าอัตโนมัติ
- **Unit Combat:** ยูนิตชนกันจะหยุดสู้กันแบบ damage-over-time ตัวที่รอดเดินหน้าบุกฐานต่อ
- **FX:** Warp spawn (สเกล 0→1 + วงแหวนขยาย), ระเบิดเป็นเศษ 3D, HP bar ลอยแบบ billboard, หมุนหันตามทิศทางด้วย quaternion slerp

## วิธีรัน
```bash
npm install
npm start
# เปิด http://localhost:3000
```

## วิธีเล่น
1. Host กด "สร้างห้องใหม่" แล้วแชร์รหัสห้อง 5 ตัวให้เพื่อน (รองรับ 2–46 คน/ห้อง)
2. Host เลือกโหมด:
   - **Team Mode** — แบ่ง 2 ทีม ฐานทีมละ 1,000 HP ทุบฐานฝ่ายตรงข้ามให้แตก
   - **Solo (Battle Royale)** — ฐานส่วนตัวคนละ 300 HP ซื้อยูนิตโจมตีต้องเลือกเป้าหมาย (หรือสุ่ม) คนสุดท้ายที่รอดชนะ
3. ตอบโจทย์ลิมิตเพื่อรับเหรียญ — เลือกระดับความเสี่ยงเอง:

| ระดับ | ตัวเลือก | ตอบถูก | ตอบผิด (ล็อก UI) |
|---|---|---|---|
| Lv.1 | 2 | +15 | 3 วินาที |
| Lv.2 | 4 | +30 | 5 วินาที |
| Lv.3 | 6 | +70 | 10 วินาที |
| พิมพ์คำตอบ | — | +150 | 20 วินาที |

4. ใช้เหรียญซื้อของในร้านค้า:

| ไอเทม | ราคา | ผล |
|---|---|---|
| 🛸 Mini Drone | 30 | เร็ว เลือดน้อย |
| 🤖 Shield Mech | 100 | ช้า เลือดหนา (แทงก์) |
| 💥 Limit Breaker | 350 | บอส ดาเมจฐานมหาศาล |
| 🔫 Laser Turret Lv.1-3 | 70/140/250 | ป้อมยิงศัตรูในเลน 35 วิ (วางค้างได้สูงสุดระดับละ 5 ป้อมต่อคน) |
| 🧱 Firewall Barrier | 75 | กำแพงกันฐาน มี 45 HP อยู่จนกว่าจะพัง (วางซ้ำไม่ได้ตอนที่ยังอยู่) |
| 🔧 Emergency Repair | 200 | ซ่อมฐานทันที +10% (คูลดาวน์ 15 วิ/คน) |
| 🌫️ DDoS Fog | 120 | เบลอโจทย์ศัตรู 1 คน (เลือกเป้าหมายหรือสุ่ม) 6 วิ (คูลดาวน์ 15 วิ/คน) |
| 🌀 Glitch Shuffle | 180 | สลับตำแหน่งปุ่มตอบของศัตรู 1 คน (เลือกเป้าหมายหรือสุ่ม) 5 วิ (คูลดาวน์ 15 วิ/คน) |

## โครงสร้างโปรเจ็กต์
```
server/
  index.js       # Express + Socket.io event wiring
  room.js        # Room class: สถานะห้อง + positional simulation (tick 250ms, aggro/combat)
  mathEngine.js  # คลังโจทย์ลิมิต 15 ข้อ + สุ่มตัวเลือกหลอก + ตรวจคำตอบ
  constants.js   # ค่าสมดุลเกม (ราคา/HP/ดาเมจ/ความเร็ว/รัศมี aggro)
public/
  index.html     # 4 หน้าจอ: Home / Lobby / Game / End
  css/style.css  # Pure White Theme + Responsive (Portrait/Landscape)
  js/arena3d.js  # เรนเดอร์สนามรบ 3D ด้วย Three.js (อนิเมชัน/FX ฝั่ง client)
  js/main.js     # Socket client, Math Zone, Shop, Sabotage effects
```
