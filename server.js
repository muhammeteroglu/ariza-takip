/* -------------------- KÜTÜPHANELER -------------------- */
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mysql2 from 'mysql2/promise';
import cors from 'cors';
import 'dotenv/config';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';

const JWT_SECRET = process.env.JWT_SECRET;

/* ------------------- DİZİN YARDIMCI ------------------- */
const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

/* ----------------- UYGULAMA / MIDDLEWARE ------------------ */
const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '7mb' }));
app.use(cookieParser());

// Simple auth check: yoksa login.html'e yönlendir
const authMiddleware = (req, res, next) => {
  const token = req.cookies.token;
  if (!token) {
    console.log('Token bulunamadı, yönlendirme yapılıyor');
    return res.redirect('/login.html');
  }
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    console.log('Token doğrulandı, kullanıcı:', req.user);
    next();
  } catch (err) {
    console.log('Token doğrulama hatası:', err.message);
    return res.redirect('/login.html');
  }
};

/* ----------------- STATİC DOSYALAR ------------------ */
// Login sayfası (eğer zaten girişli ise anasayfaya)
app.get('/login.html', (req, res) => {
  const token = req.cookies.token;
  if (token) {
    try { jwt.verify(token, JWT_SECRET); return res.redirect('/'); }
    catch {}
  }
  res.sendFile(path.join(__dirname, 'login.html'));
});

// Stil, script ve logo gibi varlıklar
app.get('/style.css',  (req, res) => res.sendFile(path.join(__dirname, 'style.css')));
app.get('/script.js', (req, res) => res.sendFile(path.join(__dirname, 'script.js')));
// public/img altındaki tüm resimler için
app.use('/img', express.static(path.join(__dirname, 'public', 'img')));

// Sabit foto klasörü (kullanıcı kollajları) herkese açık
await fs.promises.mkdir(path.join(__dirname, 'public', 'img', 'fixed'), { recursive: true });

// orijinal ham fotoğraflar
app.use(
  '/Photos',
  express.static(path.join(__dirname, 'public', 'Photos'))
);

/* ------------------ VERİTABANI ------------------ */
const db = await mysql2.createPool({
  host:     process.env.DB_HOST,
  user:     process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 5,
  namedPlaceholders: true
});

/* -------------------- API ----------------------- */
// 1) Giriş
app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password)
    return res.status(400).json({ ok:false, error:'Eksik bilgi' });

  const [rows] = await db.execute(
    'SELECT id, username, password_hash, name, role FROM users WHERE username = :username',
    { username }
  );
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ ok:false, error:'Geçersiz kullanıcı veya şifre' });
  }

  const token = jwt.sign(
    { id: user.id, role: user.role, name: user.name },
    JWT_SECRET,
    { expiresIn: '2h' }
  );
  res.cookie('token', token, { httpOnly:true, sameSite:'Lax' }).json({ ok:true });
});

// 2) Me (profil doğrulama)
app.get('/api/me', authMiddleware, (req, res) => {
  res.json({ ok:true, user:req.user });
});

// ——— Admin için Kullanıcı Listesi ———
// GET /api/users  → id, username, name, role döner
app.get('/api/users', authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ ok:false, error:'Yetkisiz erişim' });
  }
  const [users] = await db.execute(
    'SELECT id, username, name, role FROM users ORDER BY name'
  );
  res.json({ ok:true, users });
});

// 3) Logout
app.post('/api/logout', (_, res) => {
  res.clearCookie('token').json({ ok:true });
});

// ——— Admin için Kullanıcı Güncelle (PATCH) ———
app.patch('/api/users/:id', authMiddleware, async (req, res) => {
  // Sadece admin yetkisiyle
  if (req.user.role !== 'admin') {
    return res.status(403).json({ ok:false, error:'Yetkisiz erişim' });
  }

  const { id } = req.params;
  // Güncellenebilir alanları body’den alıyoruz
  const { name, username, role, password } = req.body;
  const fields = [];
  const params = { id };

  if (name)     { fields.push('name = :name'); params.name = name; }
  if (username) { fields.push('username = :username'); params.username = username; }
  if (role)     { fields.push('role = :role'); params.role = role; }
  // Eğer şifre güncellemesi desteklemek isterseniz:
  if (password) {
    const hash = await bcrypt.hash(password, 10);
    fields.push('password_hash = :hash');
    params.hash = hash;
  }

  if (fields.length === 0) {
    return res.status(400).json({ ok:false, error:'Güncellenecek alan yok' });
  }

  const sql = `UPDATE users SET ${fields.join(', ')} WHERE id = :id`;
  const [result] = await db.execute(sql, params);
  res.json({ ok:true, affected: result.affectedRows });
});

// ——— Kullanıcı kendi profilini güncelle ———
app.patch('/api/me', authMiddleware, async (req, res) => {
  const userId = req.user.id;
  const { name, username, password } = req.body;
  const fields = [];
  const params = { id: userId };

  if (name)     { fields.push('name = :name'); params.name     = name; }
  if (username) { fields.push('username = :username'); params.username = username; }
  if (password) {
    const hash = await bcrypt.hash(password, 10);
    fields.push('password_hash = :hash');
    params.hash = hash;
  }

  if (!fields.length) {
    return res.status(400).json({ ok:false, error:'Güncellenecek alan yok' });
  }

  const sql = `UPDATE users SET ${fields.join(', ')} WHERE id = :id`;
  const [result] = await db.execute(sql, params);
  res.json({ ok:true, affected: result.affectedRows });
});

// ——— Admin için Kullanıcı Oluştur (POST) ———
app.post('/api/users', authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin')
    return res.status(403).json({ ok:false, error:'Yetkisiz' });

  const { name, username, password, role = 'user' } = req.body;
  if (!name || !username || !password)
    return res.status(400).json({ ok:false, error:'İsim, kullanıcı adı ve şifre zorunlu' });

  const [[dup]] = await db.execute('SELECT id FROM users WHERE username = :u', { u: username });
  if (dup) return res.status(409).json({ ok:false, error:'Kullanıcı adı mevcut' });

  const hash = await bcrypt.hash(password, 10);

  const [result] = await db.execute(
    `INSERT INTO users (name, username, password_hash, role)
     VALUES (:n, :u, :h, :r)`,
    { n: name, u: username, h: hash, r: role }
  );

  res.json({ ok:true, id: result.insertId });
});

// ——— Admin için Kullanıcı Güncelle (PATCH) ———
app.patch('/api/users/:id', authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ ok:false, error:'Yetkisiz erişim' });
  }

  const { id } = req.params;
  const { name, username, role, password } = req.body;
  const fields = [];
  const params = { id };

  if (name)     { fields.push('name = :name');           params.name     = name; }
  if (username) { fields.push('username = :username');   params.username = username; }
  if (role)     { fields.push('role = :role');           params.role     = role; }

  if (password) {
    const hash = await bcrypt.hash(password, 10);
    fields.push('password_hash = :hash');
    params.hash = hash;
  }

  if (fields.length === 0) {
    return res.status(400).json({ ok:false, error:'Güncellenecek alan yok' });
  }

  const sql = `UPDATE users SET ${fields.join(', ')} WHERE id = :id`;
  const [result] = await db.execute(sql, params);
  res.json({ ok:true, affected: result.affectedRows });
});

// ——— Admin için Kullanıcı Sil (DELETE) ———
app.delete('/api/users/:id', authMiddleware, async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ ok:false, error:'Yetkisiz erişim' });
  }
  const { id } = req.params;
  const [result] = await db.execute(
    'DELETE FROM users WHERE id = ?',
    [id]
  );
  res.json({ ok:true, affected: result.affectedRows });
});

// 4) Arıza güncelleme + sabit foto + saha kullanıcısı + zaman
app.post('/api/save-collage', authMiddleware, async (req, res) => {
  try {
    const { mahalle, arizaID: ariza_id, subgroup='', id } = req.body;
    const image = req.body.image;
    if (!mahalle || !id || !image) throw new Error('Eksik parametre');

    // Klasör hazırlık
    const folder = path.join(__dirname, 'public', 'img', 'fixed', mahalle, subgroup);
    await fs.promises.mkdir(folder, { recursive: true });

    // Dosya kaydetme
    const fileName = `${ariza_id}_fixed.jpg`;
    const filePath = path.join(folder, fileName);
    const b64 = image.replace(/^data:image\/\w+;base64,/, '');
    await fs.promises.writeFile(filePath, b64, 'base64');

    // DB güncelleme
    const relPath        = path.posix.join('img','fixed',mahalle,subgroup,fileName);
    const assignedUserID = req.user.id;
    const fixedTime      = new Date();

    const [result] = await db.execute(
      `UPDATE arizalar
          SET FixedPhotoPath  = :path,
              AssignedUserID = :assignedUserID,
              fixedTime      = :fixedTime
        WHERE ID = :id`,
      { path:relPath, assignedUserID, fixedTime, id }
    );

    return res.json({ ok:true, path:relPath, affected:result.affectedRows });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ ok:false, error:String(err) });
  }
});

// 5) Arıza kayıtları (korumalı)
app.get('/api/records', authMiddleware, async (_, res) => {
  try {
    const [rows] = await db.execute(
      `SELECT ID, ArizaID, Mahalle, Lat, Lng,
              Kordinatlar, GoogleMapsAdres,
              ImagePath, FixedPhotoPath,
              AssignedUserID, fixedTime
         FROM arizalar`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok:false, error:String(err) });
  }
});

// 6) Rota yönetimi (korumalı)
// - Rotaları listele
app.get('/api/routes', authMiddleware, async (req, res) => {
  const user = req.user;
  let sql    = 'SELECT id, user_id, name, start_date, end_date, created_at FROM routes';
  const params = {};

  // eğer admin değilse, sadece kendi rotalarını döndür
  if (user.role !== 'admin') {
    sql += ' WHERE user_id = :user_id';
    params.user_id = user.id;
  }

  const [routes] = await db.execute(sql, params);
  res.json({ ok:true, routes });
});

// - Rota oluştur
app.post('/api/routes', authMiddleware, async (req, res) => {
  const { user_id, name, start_date, end_date } = req.body;
  const [result] = await db.execute(
    `INSERT INTO routes (user_id, name, start_date, end_date)
      VALUES (:user_id, :name, :start_date, :end_date)`,
    { user_id, name, start_date, end_date }
  );
  res.json({ ok:true, routeId:result.insertId });
});
// - Rota’ya iş ekle
app.get('/api/routes/:id/items', authMiddleware, async (req, res) => {
  const routeId = req.params.id;
  const [items] = await db.execute(
    `SELECT id, route_id, ariza_id, sort_order
       FROM route_items WHERE route_id = :routeId
    ORDER BY sort_order`,
    { routeId }
  );
  res.json({ ok:true, items });
});

app.post('/api/routes/:id/items', authMiddleware, async (req, res) => {
  const routeId     = req.params.id;
  const { ariza_id, sort_order } = req.body;
  await db.execute(
    `INSERT INTO route_items (route_id, ariza_id, sort_order)
      VALUES (:routeId, :ariza_id, :sort_order)`,
    { routeId, ariza_id, sort_order }
  );
  res.json({ ok:true });
});

// --- Admin için Rota Sil (DELETE) ---
app.delete('/api/routes/:id', authMiddleware, async (req, res) => {
  try {
    const routeId = +req.params.id;
    console.log(`DELETE isteği alındı, routeId: ${routeId}`);
    const [[route]] = await db.execute(
      'SELECT user_id FROM routes WHERE id = :routeId',
      { routeId }
    );
    console.log('Rota sorgu sonucu:', route);
    if (!route) {
      return res.status(404).json({ ok: false, error: 'Rota bulunamadı' });
    }
    if (req.user.role !== 'admin' && route.user_id !== req.user.id) {
      return res.status(403).json({ ok: false, error: 'Yetkisiz erişim' });
    }
    await db.execute(
      'DELETE FROM route_items WHERE route_id = :routeId',
      { routeId }
    );
    const [result] = await db.execute(
      'DELETE FROM routes WHERE id = :routeId',
      { routeId }
    );
    if (result.affectedRows === 0) {
      return res.status(500).json({ ok: false, error: 'Rota silme başarısız' });
    }
    res.json({ ok: true, affected: result.affectedRows });
  } catch (err) {
    console.error('Rota silme hatası:', err);
    res.status(500).json({ ok: false, error: String(err) });
  }
});

// ——— Rota güncelle ———
app.patch('/api/routes/:id', authMiddleware, async (req, res) => {
  const routeId = +req.params.id;
  const { name, start_date, end_date } = req.body;

  // 1) Rota var mı ve yetkiniz var mı kontrolü
  const [[route]] = await db.execute(
    'SELECT user_id FROM routes WHERE id = :routeId',
    { routeId }
  );
  if (!route) {
    return res.status(404).json({ ok: false, error: 'Rota bulunamadı' });
  }
  if (req.user.role !== 'admin' && route.user_id !== req.user.id) {
    return res.status(403).json({ ok: false, error: 'Yetkisiz erişim' });
  }

  // 2) Güncelleme sorgusu
  const [result] = await db.execute(
    `UPDATE routes
        SET name       = :name,
            start_date = :start_date,
            end_date   = :end_date
      WHERE id = :routeId`,
    { name, start_date, end_date, routeId }
  );

  if (result.affectedRows === 0) {
    return res.status(500).json({ ok: false, error: 'Güncelleme başarısız' });
  }

  res.json({ ok: true });
});

// GET /api/routes/:id  → route metadata + içindeki arızalar
app.get('/api/routes/:id', authMiddleware, async (req, res) => {
  const routeId = +req.params.id;
  // rota var mı ve yetkiniz var mı kontrolü
  const [[route]] = await db.execute(
    'SELECT id, user_id, name, start_date, end_date FROM routes WHERE id = :routeId',
    { routeId }
  );
  if (!route) return res.status(404).json({ ok:false, error:'Rota bulunamadı' });
  if (req.user.role !== 'admin' && route.user_id !== req.user.id) {
    return res.status(403).json({ ok:false, error:'Yetkisiz erişim' });
  }

  const [items] = await db.execute(
    `SELECT ri.id, ri.sort_order,
            a.ID   AS ariza_pk,
            a.ArizaID, a.Mahalle, a.Lat, a.Lng, a.FixedPhotoPath
       FROM route_items ri
       JOIN arizalar a ON ri.ariza_id = a.ID
      WHERE ri.route_id = :routeId
      ORDER BY ri.sort_order`,
    { routeId }
  );

  res.json({ ok:true, route, items });
});

/* -------------------- SAYFA YÖNLENDİRME -------------------- */
// Korumalı ana sayfa
app.get(['/', '/index.html'], authMiddleware, (_, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`⇢ API http://localhost:${PORT}`));
