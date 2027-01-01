'use strict';

const crypto = require('node:crypto');
const mfa = require('./mfa');
const {kbm}=require('./kbm');
const {
  Sessions,
  PersistentThrottle,
  Activation
} = require('./cloud-security');
const {
  ABSOLUTE_MS
} = require('./security');
const dummySalt = crypto.randomBytes(16).toString('hex');
const DUMMY = {
  salt: dummySalt,
  digest: crypto.scryptSync(crypto.randomBytes(32), dummySalt, 64).toString('hex')
};
async function route(req, res, db, mfaKey, siteRole = 'standby', mode = 'acceptance') {
  const username = 'admin-siap-v2';
  const adminAccount = await db.prepare("SELECT * FROM users WHERE id=0 AND active=1 AND role='admin'").get();
  const sessions = new Sessions(db),
    loginThrottle = new PersistentThrottle(db, 'login'),
    passwordThrottle = new PersistentThrottle(db, 'password'),
    activateThrottle = new PersistentThrottle(db, 'activate'),
    issueThrottle = new PersistentThrottle(db, 'issue'),
    activation = new Activation(db, mfaKey);
  if (!adminAccount) return res.writeHead(503, {
    'Content-Type': 'application/json'
  }).end(JSON.stringify({
    message: 'SIAP belum disiapkan.'
  }));
  const u = new URL(req.siapUrl, 'https://siap.invalid'),
    p = u.pathname,
    m = req.method;
  const roles = ['principal', 'teacher', 'attendance', 'library', 'subject_teacher', 'piket'];
  const roleTabs = {
    admin: ['dashboard', 'classes', 'settings', 'students', 'scan', 'schedule', 'report', 'recap', 'library', 'accounts', 'kbm', 'backup'],
    principal: ['dashboard', 'report', 'recap', 'kbm', 'password'],
    teacher: ['dashboard', 'report', 'recap', 'kbm', 'password'],
    attendance: ['scan', 'kbm', 'password'],
    subject_teacher: ['kbm','password'],
    piket: ['kbm','password'],
    library: ['library', 'password']
  };
  const userList = async () => await db.prepare('SELECT id,login,display_name,role,class_name,active,must_change,mfa_reset_at,EXISTS(SELECT 1 FROM mfa_accounts WHERE user_id=users.id) AS mfa_enabled FROM users WHERE id>0 ORDER BY login').all();
  function secret(pw) {
    if (typeof pw !== 'string' || pw.length < 12 || pw.length > 128) throw Error('Isi password 12–128 karakter.');
    const salt = crypto.randomBytes(16).toString('hex');
    return [salt, crypto.scryptSync(pw, salt, 64).toString('hex')];
  }
  function checkSecret(pw, u) {
    return typeof pw === 'string' && pw.length <= 128 && crypto.timingSafeEqual(crypto.scryptSync(pw, u.salt, 64), Buffer.from(u.digest, 'hex'));
  }
  // Akun demo memakai hash scrypt hasil enrollment baru, bukan password plaintext.
  const dummyAccount = DUMMY;
  async function revoke(id) {
    await sessions.revoke(id);
  }
  async function securityAudit(actor, event) {
    await db.prepare('INSERT INTO security_audit(at,actor,event) VALUES(?,?,?)').run(new Date().toISOString(), actor, event);
    await db.exec('DELETE FROM security_audit WHERE id <= (SELECT COALESCE(MAX(id)-2000,0) FROM security_audit)');
  }
  function limited(res, seconds) {
    res.setHeader('Retry-After', String(seconds));
    return err(res, 429, 'Terlalu banyak percobaan. Tunggu ' + seconds + ' detik sebelum mencoba kembali.');
  }
  async function auditAccount(actor, action, target) {
    await db.prepare('INSERT INTO account_audit(actor,action,target,at) VALUES(?,?,?,?)').run(actor, action, target, new Date().toISOString());
  }
  async function accountInput(b) {
    const login = String(b.login || '').trim().toLowerCase(),
      name = String(b.display_name || '').trim(),
      role = b.role,
      cl = role === 'teacher' ? String(b.class_name || '').trim() : '';
    if (!/^[a-z0-9_.-]{3,40}$/.test(login) || login === username.toLowerCase() || !name || name.length > 100 || !roles.includes(role) || role === 'teacher' && !(await db.prepare('SELECT name FROM classes WHERE name=?').get(cl))) throw Error('Isi username unik (3–40 karakter), nama, peran dan rombel wali kelas dengan benar.');
    return [login, name, role, cl];
  }
  function allowed(actor, p, m) {
    if (actor.role === 'admin') return true;
    if (actor.must_change) return false;
    if (actor.role === 'library') return m === 'GET' && ['/api/library/books', '/api/library/loans', '/api/library/export'].includes(p) || m === 'GET' && /^\/api\/library\/books\/\d+\/qr$/.test(p) || m === 'POST' && ['/api/library/books', '/api/library/import', '/api/library/member', '/api/library/borrow', '/api/library/return'].includes(p) || m === 'PUT' && /^\/api\/library\/books\/\d+$/.test(p);
    if (actor.role === 'attendance') return p === '/api/scan' && m === 'POST';
    if (['principal', 'teacher'].includes(actor.role)) return m === 'GET' && ['/api/report', '/api/export', '/api/recap', '/api/recap-export', '/api/students', '/api/attendance-audit', '/api/attendance-calendar'].includes(p);
    return false;
  }
  const scoped = (actor, rows) => actor.role === 'teacher' ? rows.filter(r => r.class === actor.class_name) : rows;
  const tz = 'Asia/Makassar';
  const dateFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const timeFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  const today = () => dateFmt.format(new Date());
  const ruleFor = async day => (await db.prepare('SELECT * FROM attendance_rules WHERE effective_day<=? ORDER BY effective_day DESC LIMIT 1').get(day)) || null;
  const isClock = x => typeof x === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x);
  const fullClock = x => typeof x === 'string' && /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(x);
  const normalizeClock = x => isClock(x) ? x + ':00' : fullClock(x) ? x : null;
  const stateFor = async (id, day) => {
    const a = await db.prepare('SELECT arrival,departure FROM attendance WHERE student_id=? AND day=?').get(id, day);
    const b = await db.prepare('SELECT status FROM attendance_absence WHERE student_id=? AND day=?').get(id, day);
    return {
      arrival: a?.arrival || null,
      departure: a?.departure || null,
      absence: b?.status || null
    };
  };
  const labels = (r, rule) => ({
    ...r,
    arrival_status: r.absence || (r.arrival ? rule ? r.arrival > rule.start_time + ':00' ? 'Terlambat' : 'Tepat waktu' : 'Hadir (jadwal belum ada)' : 'Belum tercatat'),
    departure_status: r.departure ? rule ? r.departure < rule.end_time + ':00' ? 'Pulang awal' : 'Sesuai jadwal' : 'Sudah pulang (jadwal belum ada)' : '—'
  });
  const token = () => 'SIAP2-' + crypto.randomBytes(18).toString('hex');
  const json = (res, status, obj) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8'
    });
    res.end(JSON.stringify(obj));
  };
  const err = (res, status, message) => json(res, status, {
    message
  });
  class InputError extends Error {
    constructor(message, status = 400) {
      super(message);
      this.status = status;
    }
  }
  const read = async req => req.siapBody;
  const cookie = req => (req.headers.cookie || '').match(/(?:^|;\s*)__Host-siap-v2=([a-f0-9]{64})(?:;|$)/)?.[1];
  const cookieOpts = '; Path=/; HttpOnly; SameSite=Strict; Secure';
  function studentInput(b) {
    const nis = String(b.nis || '').trim(),
      nisn = String(b.nisn || '').trim(),
      name = String(b.name || '').trim(),
      cl = String(b.class || '').trim();
    if (!/^[\w-]{1,30}$/.test(nis) || !name || name.length > 100 || !cl || cl.length > 40 || nisn && !/^\d{10}$/.test(nisn)) throw Error('Isi NIS, nama, dan kelas dengan benar; NISN opsional (10 digit).');
    return [nis, nisn, name, cl];
  }
  const className = x => {
    const v = String(x || '').trim();
    if (!v || v.length > 40) throw Error('Isi nama rombel (maksimal 40 karakter).');
    return v;
  };
  const imageData = x => {
    if (x === '') return '';
    if (typeof x !== 'string' || x.length > 100000 || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(x)) throw Error('Isi gambar PNG/JPEG yang valid (maksimal 70 KB).');
    const b = Buffer.from(x.split(',')[1], 'base64');
    if (b.length > 70000 || !(x.startsWith('data:image/png') ? b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) : b[0] === 255 && b[1] === 216 && b[2] === 255)) throw Error('Isi gambar PNG/JPEG yang valid (maksimal 70 KB).');
    return x;
  };
  const settingsKeys = ['logo1', 'logo2', 'sign1', 'sign2', 'headName', 'libraryName', 'headNip', 'libraryNip'];
  const getSettings = async () => Object.fromEntries((await db.prepare('SELECT key,value FROM settings').all()).map(r => [r.key, r.value]));
  const validDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
  const report = async d => {
    const rule = await ruleFor(d);
    return (await db.prepare(`SELECT s.id,s.nis,s.name,s.class,s.active,a.arrival,a.departure,b.status AS absence FROM students s LEFT JOIN attendance a ON a.student_id=s.id AND a.day=? LEFT JOIN attendance_absence b ON b.student_id=s.id AND b.day=? WHERE s.active=1 OR a.student_id IS NOT NULL OR b.student_id IS NOT NULL ORDER BY s.class,s.name`).all(d, d)).map(r => labels(r, rule));
  };
  const csvCell = x => '"' + String(x ?? '').replace(/^(?:[\s]*[=+\-@]|[\t\r\n])/, "'$&").replace(/"/g, '""') + '"';

  // Tahap 4: rekap read-only berdasarkan tanggal, rombel, dan murid.
  function recapParams(u) {
    const start = u.searchParams.get('start') || today(),
      end = u.searchParams.get('end') || today(),
      daysMode = u.searchParams.get('days') || 'all',
      cl = u.searchParams.get('class') || '',
      id = u.searchParams.get('student') || '';
    if (!validDay(start) || !validDay(end) || start > end || end > today() || !['all', 'weekdays'].includes(daysMode) || cl.length > 40 || id && !/^[1-9]\d{0,14}$/.test(id)) return null;
    const span = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
    if (span > 366) return null;
    return {
      start,
      end,
      daysMode,
      cl,
      id
    };
  }
  const emptyCounts = () => ({
    days: 0,
    present: 0,
    onTime: 0,
    late: 0,
    noRule: 0,
    departed: 0,
    early: 0,
    missingDeparture: 0,
    izin: 0,
    sakit: 0,
    alpa: 0,
    unrecorded: 0
  });
  function countRow(o, r) {
    o.days++;
    if (r.arrival) {
      o.present++;
      if (r.arrival_status === 'Tepat waktu') o.onTime++;else if (r.arrival_status === 'Terlambat') o.late++;else o.noRule++;
      if (r.departure) {
        o.departed++;
        if (r.departure_status === 'Pulang awal') o.early++;
      } else o.missingDeparture++;
    } else if (r.absence === 'Izin') o.izin++;else if (r.absence === 'Sakit') o.sakit++;else if (r.absence === 'Alpa') o.alpa++;else o.unrecorded++;
  }
  function finishCounts(o) {
    const verified = o.present + o.izin + o.sakit + o.alpa;
    return {
      ...o,
      verified,
      rate: verified ? Math.round(o.present / verified * 10000) / 100 : null,
      coverage: o.days ? Math.round(verified / o.days * 10000) / 100 : null
    };
  }
  async function recap(q) {
    const all = emptyCounts(),
      byStudent = new Map(),
      byClass = new Map(),
      daily = [];
    const roster = await db.prepare('SELECT id,nis,name,class,active FROM students ORDER BY class,name,id').all();
    const chosen = roster.filter(r => (!q.cl || r.class === q.cl) && (!q.id || String(r.id) === q.id));
    const attendance = await db.prepare('SELECT student_id,day,arrival,departure FROM attendance WHERE day>=? AND day<=?').all(q.start, q.end);
    const absences = await db.prepare('SELECT student_id,day,status FROM attendance_absence WHERE day>=? AND day<=?').all(q.start, q.end);
    const rules = await db.prepare('SELECT * FROM attendance_rules WHERE effective_day<=? ORDER BY effective_day DESC').all(q.end);
    const at = new Map(attendance.map(x => [x.student_id + '|' + x.day, x]));
    const ab = new Map(absences.map(x => [x.student_id + '|' + x.day, x.status]));
    for (let t = Date.parse(q.start); t <= Date.parse(q.end); t += 86400000) {
      const d = new Date(t),
        dow = d.getUTCDay();
      if (q.daysMode === 'weekdays' && (dow === 0 || dow === 6)) continue;
      const day = d.toISOString().slice(0, 10),
        counts = emptyCounts(),
        rule = rules.find(x => x.effective_day <= day) || null;
      for (const s of chosen) {
        const key = s.id + '|' + day,
          a = at.get(key),
          absence = ab.get(key) || null;
        if (!s.active && !a && !absence) continue;
        const r = labels({
          ...s,
          arrival: a?.arrival || null,
          departure: a?.departure || null,
          absence
        }, rule);
        if (!byStudent.has(r.id)) byStudent.set(r.id, {
          id: r.id,
          nis: r.nis,
          name: r.name,
          class: r.class,
          active: r.active,
          ...emptyCounts()
        });
        if (!byClass.has(r.class)) byClass.set(r.class, {
          class: r.class,
          ...emptyCounts()
        });
        for (const x of [all, counts, byStudent.get(r.id), byClass.get(r.class)]) countRow(x, r);
      }
      daily.push({
        day,
        ...finishCounts(counts)
      });
    }
    return {
      filters: q,
      calendarDays: daily.length,
      total: finishCounts(all),
      students: [...byStudent.values()].map(finishCounts),
      classes: [...byClass.values()].map(finishCounts),
      daily
    };
  }
  // Tahap 5: satu baris untuk satu eksemplar fisik, transaksi terpisah dari presensi.
  const libMeta = [["isbn", "ISBN / ISSN", 32, ""], ["edition", "Edisi", 60, ""], ["publisher", "Penerbit", 120, ""], ["publish_place", "Tempat terbit", 100, ""], ["publish_year", "Tahun terbit", 4, ""], ["physical", "Deskripsi fisik (halaman, ukuran)", 120, ""], ["series", "Judul seri", 120, ""], ["classification", "Klasifikasi (DDC)", 40, ""], ["call_number", "Nomor panggil", 80, ""], ["language", "Bahasa", 60, "Indonesia"], ["gmd", "GMD / jenis bahan", 60, "Text"], ["subject", "Subjek", 150, ""], ["notes", "Catatan", 300, ""], ["location", "Lokasi / rak", 100, ""], ["collection_type", "Tipe koleksi", 60, ""], ["source", "Sumber perolehan", 100, ""]];
  const libKeys = ['accession', 'title', 'author', 'category', ...libMeta.map(x => x[0])];
  const libInsert = db.prepare(`INSERT INTO library_books(${libKeys.join(',')},token) VALUES(${libKeys.map(() => '?').join(',')},?)`);
  const libUpdate = db.prepare(`UPDATE library_books SET ${libKeys.map(k => k + '=?').join(',')},active=? WHERE id=?`);
  const libToken = () => 'SIAPB2-' + crypto.randomBytes(18).toString('hex');
  const libBookRows = async () => await db.prepare(`SELECT b.id,b.accession,b.title,b.author,b.category,b.active,${libMeta.map(x => 'b.' + x[0]).join(',')},CASE WHEN l.id IS NOT NULL THEN 'Dipinjam' WHEN b.active=0 THEN 'Nonaktif' ELSE 'Tersedia' END AS status FROM library_books b LEFT JOIN library_loans l ON b.id=l.book_id AND l.returned_day IS NULL ORDER BY b.title,b.accession`).all();
  const libLoans = async () => (await db.prepare('SELECT * FROM library_loans ORDER BY id DESC').all()).map(l => ({
    ...l,
    status: l.returned_day ? 'Dikembalikan' : l.due_day < today() ? 'Terlambat' : 'Dipinjam',
    late: l.returned_day ? l.returned_day > l.due_day : l.due_day < today()
  }));
  const libInput = (b, old = {}) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw Error('Isi data buku yang valid.');
    const a = ['accession', 'title', 'author', 'category'].map(k => String(b[k] ?? '').trim());
    if (!a[0] || a[0].length > 40 || !a[1] || a[1].length > 180 || a[2].length > 100 || !a[3] || a[3].length > 60) throw Error('Isi nomor inventaris, judul, kategori dan penulis dengan panjang yang valid.');
    for (const [k, label, max, def] of libMeta) {
      const v = String(b[k] ?? old[k] ?? def).trim();
      if (v.length > max || k === 'publish_year' && v && !/^\d{4}$/.test(v)) throw Error('Isi ' + label + ' dengan benar (maksimal ' + max + ' karakter).');
      a.push(v);
    }
    return a;
  };
  try {
    if (!p.startsWith('/api/')) return err(res, 404, 'Tidak ditemukan');
    if (p === '/api/health' && m === 'GET') {
      await db.prepare('SELECT 1 FROM kbm_room_checks LIMIT 1').get();
      if (mode === 'production') {
        // Confirm the deployed key can open the administrator's existing MFA enrollment.
        // Do not expose enrollment contents, change the OTP counter or reset anything.
        let secret;
        try {
          const row = await mfa.enrollment(db, 0);
          if (!row) return err(res, 503, 'Konfigurasi MFA administrator belum siap.');
          secret = mfa.decrypt(mfaKey, 0, row);
        } catch {
          return err(res, 503, 'Konfigurasi MFA administrator belum siap.');
        } finally {
          if (secret) secret.fill(0);
        }
      }
      return json(res, 200, {ok:true, version:'2.0.0-rc.1', database:'ready', mode, edition:siteRole==='standby'?'recovery':mode, release:'2.1.2-production-edition', kbmVersion:'2.1.2-rc.1', siteRole});
    }
    // Recovery snapshots are not a second operational database. Only authentication/session writes are permitted.
    if (siteRole !== 'primary' && m !== 'GET' && !(m === 'POST' && ['/api/login','/api/logout'].includes(p))) return err(res, 423, 'SIAP Recovery sedang standby (baca saja). Pencatatan dan perubahan data dinonaktifkan.');
    if (p === '/api/login' && m === 'POST') {
      const b = await read(req);
      const login = typeof b.user === 'string' ? b.user.trim().toLowerCase().slice(0, 100) : '';
      const pw = typeof b.password === 'string' && b.password.length <= 128 ? b.password : '';
      const key = crypto.createHash('sha256').update(login).digest('hex');
      const wait = await loginThrottle.check(key);
      if (wait) return limited(res, wait);
      let account = null;
      if (login === username.toLowerCase()) account = adminAccount;else if (siteRole === 'primary' && /^[a-z0-9_.-]{3,40}$/.test(login)) account = (await db.prepare('SELECT * FROM users WHERE login=? AND active=1').get(login)) || null;
      // Lakukan scrypt juga untuk akun tak dikenal; tidak mencatat password/IP/token.
      const verified = checkSecret(pw, account || dummyAccount);
      if (!account || !verified || !pw || !(await mfa.verify(db, mfaKey, account.id, b.otp))) {
        await loginThrottle.fail(key);
        await securityAudit('—', 'Login gagal');
        return err(res, 401, 'Login gagal. Periksa username, password, dan kode autentikator. Hubungi pengelola jika MFA belum terdaftar.');
      }
      await loginThrottle.clear(key);
      const old = cookie(req);
      if (old) await sessions.delete(old);
      const sid = await sessions.create(account.id);
      await securityAudit(account.login, 'Login MFA berhasil');
      res.setHeader('Set-Cookie', '__Host-siap-v2=' + sid + cookieOpts + '; Max-Age=' + Math.floor(ABSOLUTE_MS / 1000));
      return json(res, 200, {
        ok: true
      });
    }
    // Enrollment is limited to active, not-yet-enrolled additional accounts.
    // No MFA login session is issued at enrollment; the user must log in with a fresh code.
    if (p === '/api/mfa/activate/start' && m === 'POST') {
      const b = await read(req),
        login = typeof b.user === 'string' ? b.user.trim().toLowerCase().slice(0, 100) : '';
      const key = crypto.createHash('sha256').update(login).digest('hex');
      const wait = await loginThrottle.check(key);
      if (wait) return limited(res, wait);
      const account = /^[a-z0-9_.-]{3,40}$/.test(login) ? await db.prepare('SELECT * FROM users WHERE login=? AND active=1 AND must_change=1').get(login) : null;
      const pw = typeof b.password === 'string' && b.password.length <= 128 ? b.password : '';
      const verified = checkSecret(pw, account || dummyAccount);
      const result = account && verified && pw && !(await mfa.enrollment(db, account.id)) ? await activation.begin(account, b.code) : null;
      if (!result) {
        await loginThrottle.fail(key);
        await securityAudit('—', 'Aktivasi MFA gagal');
        return err(res, 401, 'Aktivasi gagal. Periksa username, password awal dan kode aktivasi; jika kedaluwarsa minta kode baru.');
      }
      await loginThrottle.clear(key);
      await securityAudit(account.login, 'Aktivasi MFA dimulai');
      return json(res, 200, result);
    }
    if (p === '/api/mfa/activate/finish' && m === 'POST') {
      const b = await read(req);
      const k = typeof b.ticket === 'string' && b.ticket.length <= 64 ? crypto.createHash('sha256').update(b.ticket).digest('hex') : 'invalid';
      const wait = await activateThrottle.check(k);
      if (wait) return limited(res, wait);
      const pending = await activation.get(b.ticket);
      const account = pending ? await db.prepare('SELECT * FROM users WHERE id=? AND active=1 AND must_change=1').get(pending.userId) : null;
      if (!pending || !activation.valid(account, pending) || (await mfa.enrollment(db, account.id))) {
        await activateThrottle.fail(k);
        await activation.finish(b.ticket);
        return err(res, 401, 'Aktivasi tidak valid atau kedaluwarsa. Minta kode aktivasi baru.');
      }
      const step = mfa.matchStep(pending.seed, b.otp);
      if (step === null) {
        await activateThrottle.fail(k);
        await activation.fail(b.ticket);
        return err(res, 400, 'Kode autentikator salah. Maksimal 5 percobaan per aktivasi.');
      }
      if (typeof b.password !== 'string' || b.password.length < 12 || b.password.length > 128) return err(res, 400, 'Isi password baru 12–128 karakter.');
      if (checkSecret(b.password, account)) return err(res, 400, 'Gunakan password baru yang berbeda dari password awal.');
      const [salt, digest] = secret(b.password);
      await db.exec('BEGIN IMMEDIATE;');
      try {
        await mfa.enroll(db, mfaKey, account.id, pending.seed, step);
        await db.prepare('UPDATE users SET salt=?,digest=?,must_change=0 WHERE id=?').run(salt, digest, account.id);
        await auditAccount(account.login, 'Aktivasi MFA dan password pribadi', account.login);
        await db.exec('COMMIT;');
      } catch (e) {
        await db.exec('ROLLBACK;');
        throw e;
      }
      await activation.invalidate(account.id);
      await activateThrottle.clear(k);
      await revoke(account.id);
      return json(res, 200, {
        ok: true
      });
    }
    const sid = cookie(req),
      session = await sessions.get(sid);
    if (!session) {
      res.setHeader('Set-Cookie', '__Host-siap-v2=' + cookieOpts + '; Max-Age=0');
      return err(res, 401, 'Sesi telah berakhir. Silakan login kembali.');
    }
    const actor = session.id === 0 ? adminAccount : await db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(session.id);
    if (!actor) {
      await sessions.delete(sid);
      res.setHeader('Set-Cookie', '__Host-siap-v2=' + cookieOpts + '; Max-Age=0');
      return err(res, 401, 'Akun tidak aktif.');
    }
    res.setHeader('X-SIAP-Session-Remaining', String(sessions.remaining(session)));
    if (p === '/api/logout' && m === 'POST') {
      await sessions.delete(sid);
      await securityAudit(actor.login, 'Logout');
      res.setHeader('Set-Cookie', '__Host-siap-v2=' + cookieOpts + '; Max-Age=0');
      return json(res, 200, {
        ok: true
      });
    }
    if (siteRole !== 'primary' && actor.id !== 0) {
      await sessions.delete(sid);
      res.setHeader('Set-Cookie', '__Host-siap-v2=' + cookieOpts + '; Max-Age=0');
      return err(res, 403, 'Website standby hanya dapat diperiksa oleh administrator.');
    }
    if (p === '/api/me' && m === 'GET') return json(res, 200, {
      day: today(),
      demo: mode !== 'production',
      version: '2.0.0-rc.1',
      stage: mode,
      mode,
      edition: siteRole==='standby'?'recovery':mode,
      release: '2.1.2-production-edition',
      siteRole,
      login: actor.login,
      name: actor.display_name,
      role: actor.role,
      class_name: actor.class_name,
      must_change: !!actor.must_change,
      mfa_reset_at: actor.mfa_reset_at || null,
      tabs: siteRole !== 'primary' ? ['dashboard','report','recap',...((await db.prepare("SELECT to_regclass('siap_v2.kbm_sessions') IS NOT NULL AS ready").get()).ready?['kbm']:[]),'backup'] : actor.must_change ? ['password'] : roleTabs[actor.role]
    });
    if (p === '/api/password' && m === 'PUT' && actor.id !== 0) {
      const b = await read(req);
      if ((await sessions.get(sid))?.id !== actor.id) return err(res, 401, 'Sesi telah berakhir.');
      const key = String(actor.id),
        wait = await passwordThrottle.check(key);
      if (wait) return limited(res, wait);
      if (!checkSecret(b.current, actor)) {
        await passwordThrottle.fail(key);
        await securityAudit(actor.login, 'Ganti password gagal');
        return err(res, 400, 'Password saat ini salah.');
      }
      await passwordThrottle.clear(key);
      if (b.current === b.password) return err(res, 400, 'Gunakan password baru yang berbeda.');
      const [salt, digest] = secret(b.password);
      await db.prepare('UPDATE users SET salt=?,digest=?,must_change=0 WHERE id=?').run(salt, digest, actor.id);
      await revoke(actor.id);
      await auditAccount(actor.login, 'Ganti password', actor.login);
      return json(res, 200, {
        ok: true
      });
    }
    if(p.startsWith('/api/kbm/')) return await kbm({db,actor,p,m,u,b:req.siapBody,siteRole,respond:(status,data)=>json(res,status,data)});
    if (!allowed(actor, p, m)) return err(res, 403, actor.must_change ? 'Ganti password awal terlebih dahulu.' : 'Anda tidak memiliki hak akses untuk fitur ini.');
    // Reset MFA is never a login shortcut. Reverify the administrator with
    // a single-use fresh OTP; revoke the target's old MFA/password/session.
    const rm = p.match(/^\/api\/users\/(\d+)\/mfa-reset$/);
    if (rm && m === 'POST') {
      if (actor.id !== 0) return err(res, 403, 'Akses ditolak.');
      const id = Number(rm[1]),
        b = await read(req);
      if ((await sessions.get(sid))?.id !== 0) return err(res, 401, 'Sesi administrator telah berakhir.');
      const reasons = {
        lost: 'Perangkat hilang / rusak',
        replacement: 'Penggantian perangkat',
        compromise: 'Dugaan kompromi',
        demo: 'Uji pemulihan penerimaan'
      };
      if (!Number.isSafeInteger(id) || id <= 0) return err(res, 403, 'MFA administrator utama tidak dapat direset melalui fitur ini.');
      const account = await db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(id);
      if (!account || !(await mfa.enrollment(db, id))) return err(res, 409, 'Reset hanya untuk akun tambahan aktif yang sudah terdaftar MFA.');
      if (b.targetLogin !== account.login || b.identityConfirmed !== true || typeof b.reason !== 'string' || !Object.hasOwn(reasons, b.reason)) return err(res, 400, 'Konfirmasi username, identitas dan pemberitahuan pemilik akun, serta alasan reset.');
      // Share the existing persistent admin reauth budget with invitation issuance.
      const wait = await issueThrottle.check('admin-invite');
      if (wait) return limited(res, wait);
      if (!checkSecret(b.password, adminAccount) || !(await mfa.verify(db, mfaKey, 0, b.otp))) {
        await issueThrottle.fail('admin-invite');
        await securityAudit(actor.login, 'Otorisasi reset MFA gagal');
        return err(res, 403, 'Verifikasi administrator gagal. Gunakan password dan OTP terbaru.');
      }
      await issueThrottle.clear('admin-invite');
      const temporaryPassword = crypto.randomBytes(24).toString('base64url');
      const [salt, digest] = secret(temporaryPassword),
        resetAt = new Date().toISOString();
      let issued;
      await db.exec('BEGIN IMMEDIATE');
      try {
        if ((await db.prepare('DELETE FROM mfa_accounts WHERE user_id=?').run(id)).changes !== 1) throw Error('Status MFA berubah.');
        await db.prepare('UPDATE users SET salt=?,digest=?,must_change=1,mfa_reset_at=? WHERE id=? AND active=1').run(salt, digest, resetAt, id);
        const updated = await db.prepare('SELECT * FROM users WHERE id=?').get(id);
        // Issue prior to commit so capacity failure rolls back password/MFA changes.
        issued = await activation.issue(updated);
        await auditAccount(actor.login, 'Reset MFA: ' + reasons[b.reason], account.login);
        await securityAudit(actor.login, 'Reset MFA akun tambahan berhasil');
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK');
        await activation.invalidate(id);
        throw e;
      }
      await revoke(id);
      return json(res, 200, {
        login: account.login,
        temporaryPassword,
        code: issued.code,
        minutes: issued.minutes
      });
    }
    const im = p.match(/^\/api\/users\/(\d+)\/mfa-invite$/);
    if (im && m === 'POST') {
      if (actor.id !== 0) return err(res, 403, 'Akses ditolak.');
      const b = await read(req);
      if ((await sessions.get(sid))?.id !== 0) return err(res, 401, 'Sesi administrator telah berakhir.');
      const wait = await issueThrottle.check('admin-invite');
      if (wait) return limited(res, wait);
      if (!checkSecret(b.password, adminAccount) || !(await mfa.verify(db, mfaKey, 0, b.otp))) {
        await issueThrottle.fail('admin-invite');
        await securityAudit(actor.login, 'Otorisasi aktivasi MFA gagal');
        return err(res, 403, 'Verifikasi administrator gagal. Gunakan password dan OTP terbaru.');
      }
      await issueThrottle.clear('admin-invite');
      const id = Number(im[1]),
        account = await db.prepare('SELECT * FROM users WHERE id=? AND active=1 AND must_change=1').get(id);
      if (!account || id <= 0 || (await mfa.enrollment(db, id))) return err(res, 409, 'Aktivasi hanya untuk akun tambahan aktif yang belum terdaftar MFA.');
      const result = await activation.issue(account);
      await auditAccount(actor.login, 'Terbitkan kode aktivasi MFA', account.login);
      return json(res, 200, result);
    }
    if (p === '/api/users' && m === 'GET') return json(res, 200, await userList());
    if (p === '/api/users' && m === 'POST') {
      const b = await read(req),
        v = await accountInput(b),
        [salt, digest] = secret(b.password);
      if (await db.prepare('SELECT id FROM users WHERE login=?').get(v[0])) return err(res, 409, 'Username sudah terdaftar.');
      await db.prepare('INSERT INTO users(login,display_name,role,class_name,salt,digest,active) VALUES(?,?,?,?,?,?,?)').run(...v, salt, digest, b.active === false ? 0 : 1);
      await auditAccount(actor.login, 'Buat akun', v[0]);
      return json(res, 201, {
        ok: true
      });
    }
    const um = p.match(/^\/api\/users\/(\d+)$/);
    if (um && m === 'PUT') {
      const id = Number(um[1]);
      if (id <= 0) return err(res, 403, 'Akun utama tidak dapat diubah melalui menu ini.');
      const old = await db.prepare('SELECT * FROM users WHERE id=?').get(id);
      if (!old) return err(res, 404, 'Akun tidak ditemukan.');
      const b = await read(req),
        v = await accountInput(b);
      if (await db.prepare('SELECT id FROM users WHERE login=? AND id<>?').get(v[0], id)) return err(res, 409, 'Username sudah terdaftar.');
      if (b.password) {
        const [salt, digest] = secret(b.password);
        await db.prepare('UPDATE users SET login=?,display_name=?,role=?,class_name=?,active=?,salt=?,digest=?,must_change=1 WHERE id=?').run(...v, b.active === false ? 0 : 1, salt, digest, id);
      } else await db.prepare('UPDATE users SET login=?,display_name=?,role=?,class_name=?,active=? WHERE id=?').run(...v, b.active === false ? 0 : 1, id);
      await activation.invalidate(id);
      await revoke(id);
      await auditAccount(actor.login, b.password ? 'Ubah akun / reset password' : 'Ubah akun', v[0]);
      return json(res, 200, {
        ok: true
      });
    }
    if (p === '/api/account-audit' && m === 'GET') return json(res, 200, await db.prepare('SELECT * FROM account_audit ORDER BY id DESC LIMIT 100').all());
    if (p === '/api/security-audit' && m === 'GET') return json(res, 200, await db.prepare('SELECT at,actor,event FROM security_audit ORDER BY id DESC LIMIT 100').all());
    if (p === '/api/backup-status' && m === 'GET') {
      const size = await db.prepare("SELECT pg_database_size(current_database())::bigint AS bytes").get();
      return json(res, 200, {
        available: false,
        databaseBytes: Number(size.bytes),
        mode: 'local-encrypted-export'
      });
    }
    if (p === '/api/library/books' && m === 'GET') return json(res, 200, await libBookRows());
    if (p === '/api/library/import' && m === 'POST') {
      const b = await read(req);
      if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 50) return err(res, 400, 'Impor 1–50 eksemplar per file.');
      let inserted = 0,
        skipped = 0;
      const errors = [],
        duplicates = [];
      const exists = db.prepare('SELECT id FROM library_books WHERE accession=?');
      await db.exec('BEGIN IMMEDIATE');
      try {
        for (let i = 0; i < b.rows.length; i++) {
          let v;
          try {
            v = libInput(b.rows[i]);
          } catch (e) {
            errors.push({
              row: i + 2,
              message: e.message
            });
            continue;
          }
          if (await exists.get(v[0])) {
            skipped++;
            duplicates.push({
              row: i + 2,
              accession: v[0]
            });
            continue;
          }
          await libInsert.run(...v, libToken());
          inserted++;
        }
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK');
        throw e;
      }
      return json(res, 200, {
        inserted,
        skipped,
        errors,
        duplicates
      });
    }
    if (p === '/api/library/books' && m === 'POST') {
      const b = await read(req),
        v = libInput(b);
      if (await db.prepare('SELECT id FROM library_books WHERE accession=?').get(v[0])) return err(res, 409, 'Nomor inventaris sudah terdaftar.');
      const r = await libInsert.run(...v, libToken());
      return json(res, 201, {
        id: Number(r.lastInsertRowid)
      });
    }
    const bm = p.match(/^\/api\/library\/books\/(\d+)(?:\/(qr))?$/);
    if (bm) {
      const id = Number(bm[1]),
        book = await db.prepare('SELECT * FROM library_books WHERE id=?').get(id);
      if (!book) return err(res, 404, 'Buku tidak ditemukan.');
      if (bm[2] === 'qr' && m === 'GET') {
        let qr = null;
        try {
          qr = await require('qrcode').toDataURL(book.token, {
            width: 320,
            margin: 4,
            errorCorrectionLevel: 'M'
          });
        } catch (e) {
          if (e.code !== 'MODULE_NOT_FOUND') throw e;
        }
        return json(res, 200, {
          ...book,
          qr
        });
      }
      if (!bm[2] && m === 'PUT') {
        const b = await read(req),
          v = libInput(b, book);
        if (await db.prepare('SELECT id FROM library_books WHERE accession=? AND id<>?').get(v[0], id)) return err(res, 409, 'Nomor inventaris sudah terdaftar.');
        if (b.active === false && (await db.prepare('SELECT id FROM library_loans WHERE book_id=? AND returned_day IS NULL').get(id))) return err(res, 409, 'Buku masih dipinjam. Selesaikan pengembalian dahulu.');
        await libUpdate.run(...v, b.active === undefined ? book.active : b.active === false ? 0 : 1, id);
        return json(res, 200, {
          ok: true
        });
      }
    }
    if (p === '/api/library/member' && m === 'POST') {
      const b = await read(req);
      const s = await db.prepare('SELECT id,nis,name,class FROM students WHERE token=? AND active=1').get(String(b.code || '').trim());
      if (!s) return err(res, 404, 'Kartu tidak terdaftar atau murid tidak aktif.');
      return json(res, 200, s);
    }
    if (p === '/api/library/borrow' && m === 'POST') {
      const b = await read(req),
        s = await db.prepare('SELECT id,nis,name,class FROM students WHERE token=? AND active=1').get(String(b.member || '').trim()),
        book = await db.prepare('SELECT * FROM library_books WHERE token=? AND active=1').get(String(b.book || '').trim());
      if (!s) return err(res, 404, 'Kartu murid tidak aktif atau tidak dikenal.');
      if (!book) return err(res, 404, 'QR buku tidak aktif atau tidak dikenal.');
      await db.exec('BEGIN IMMEDIATE');
      try {
        const open = await db.prepare('SELECT book_id,book_title FROM library_loans WHERE student_id=? AND returned_day IS NULL').all(s.id);
        if (await db.prepare('SELECT id FROM library_loans WHERE book_id=? AND returned_day IS NULL').get(book.id)) {
          await db.exec('ROLLBACK');
          return err(res, 409, 'Eksemplar ini sedang dipinjam.');
        }
        if (open.length >= 3) {
          await db.exec('ROLLBACK');
          return err(res, 409, 'Batas 3 buku aktif telah tercapai.');
        }
        if (open.some(l => l.book_title.trim().toLowerCase() === book.title.trim().toLowerCase())) {
          await db.exec('ROLLBACK');
          return err(res, 409, 'Judul ini sudah dipinjam oleh murid tersebut.');
        }
        const day = today(),
          due = new Date(Date.parse(day) + 7 * 86400000).toISOString().slice(0, 10);
        await db.prepare('INSERT INTO library_loans(book_id,student_id,borrowed_day,due_day,book_title,accession,student_name,nis,class) VALUES(?,?,?,?,?,?,?,?,?)').run(book.id, s.id, day, due, book.title, book.accession, s.name, s.nis, s.class);
        await db.exec('COMMIT');
        return json(res, 201, {
          student: s.name,
          title: book.title,
          day,
          due
        });
      } catch (e) {
        await db.exec('ROLLBACK');
        throw e;
      }
    }
    if (p === '/api/library/return' && m === 'POST') {
      const b = await read(req);
      const l = await db.prepare('SELECT l.* FROM library_loans l JOIN library_books b ON b.id=l.book_id WHERE b.token=? AND l.returned_day IS NULL').get(String(b.book || '').trim());
      if (!l) return err(res, 409, 'Tidak ada peminjaman aktif untuk QR buku ini.');
      const day = today();
      await db.prepare('UPDATE library_loans SET returned_day=? WHERE id=? AND returned_day IS NULL').run(day, l.id);
      return json(res, 200, {
        student: l.student_name,
        title: l.book_title,
        day,
        late: day > l.due_day
      });
    }
    if ((p === '/api/library/loans' || p === '/api/library/export') && m === 'GET') {
      const status = u.searchParams.get('status') || 'all',
        q = (u.searchParams.get('q') || '').trim().toLowerCase().slice(0, 180);
      if (!['all', 'Dipinjam', 'Terlambat', 'Dikembalikan'].includes(status)) return err(res, 400, 'Status tidak valid.');
      const all = await libLoans(),
        rows = all.filter(l => (status === 'all' || l.status === status) && (!q || [l.student_name, l.nis, l.book_title, l.accession, l.class].some(v => v.toLowerCase().includes(q))));
      if (p === '/api/library/loans') return json(res, 200, {
        rows,
        summary: {
          open: all.filter(l => !l.returned_day).length,
          late: all.filter(l => !l.returned_day && l.late).length,
          returned: all.filter(l => l.returned_day).length
        }
      });
      const csv = [['Inventaris', 'Judul', 'NIS', 'Nama', 'Rombel', 'Pinjam', 'Jatuh tempo', 'Kembali', 'Status', 'Terlambat'], ...rows.map(l => [l.accession, l.book_title, l.nis, l.student_name, l.class, l.borrowed_day, l.due_day, l.returned_day, l.status, l.late ? 'Ya' : 'Tidak'])].map(r => r.map(csvCell).join(',')).join('\r\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="perpustakaan.csv"'
      });
      return res.end('\ufeff' + csv);
    }
    if (p === '/api/classes' && m === 'GET') return json(res, 200, await db.prepare('SELECT c.name,(SELECT COUNT(*) FROM students s WHERE s.class=c.name) AS count FROM classes c ORDER BY c.name').all());
    if (p === '/api/classes' && m === 'POST') {
      const b = await read(req);
      const name = className(b.name);
      await db.prepare('INSERT INTO classes(name) VALUES(?)').run(name);
      return json(res, 201, {
        ok: true
      });
    }
    if (p === '/api/classes' && ['PUT', 'DELETE'].includes(m)) {
      const b = await read(req),
        old = className(b.old);
      if (!(await db.prepare('SELECT name FROM classes WHERE name=?').get(old))) return err(res, 404, 'Rombel tidak ditemukan.');
      if (m === 'DELETE') {
        if (await db.prepare('SELECT id FROM users WHERE class_name=? LIMIT 1').get(old)) return err(res, 409, 'Pindahkan penugasan wali kelas terlebih dahulu.');
        if (await db.prepare('SELECT id FROM students WHERE class=? LIMIT 1').get(old)) return err(res, 409, 'Pindahkan seluruh murid sebelum menghapus rombel.');
        await db.prepare('DELETE FROM classes WHERE name=?').run(old);
      } else {
        const name = className(b.name);
        if (name !== old) {
          await db.exec('BEGIN');
          try {
            await db.prepare('INSERT INTO classes(name) VALUES(?)').run(name);
            await db.prepare('UPDATE students SET class=? WHERE class=?').run(name, old);
            await db.prepare('UPDATE users SET class_name=? WHERE class_name=?').run(name, old);
            await db.prepare('DELETE FROM classes WHERE name=?').run(old);
            await db.exec('COMMIT');
          } catch (e) {
            await db.exec('ROLLBACK');
            throw e;
          }
        }
      }
      return json(res, 200, {
        ok: true
      });
    }
    if (p === '/api/settings' && m === 'GET') return json(res, 200, await getSettings());
    if (p === '/api/settings' && m === 'PUT') {
      const b = await read(req),
        entries = [];
      for (const k of settingsKeys) {
        if (!Object.hasOwn(b, k)) continue;
        const v = k.startsWith('logo') || k.startsWith('sign') ? imageData(b[k]) : String(b[k] || '').trim();
        if (v.length > 100 && !k.startsWith('logo') && !k.startsWith('sign')) return err(res, 400, 'Teks maksimal 100 karakter.');
        entries.push([k, v]);
      }
      await db.exec('BEGIN');
      try {
        for (const [k, v] of entries) await db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK');
        throw e;
      }
      return json(res, 200, {
        ok: true
      });
    }
    if (p === '/api/import' && m === 'POST') {
      const b = await read(req);
      if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 50) return err(res, 400, 'Impor 1–50 baris per file.');
      let inserted = 0,
        skipped = 0;
      const errors = [];
      await db.exec('BEGIN');
      try {
        for (let i = 0; i < b.rows.length; i++) {
          let vals;
          try {
            vals = studentInput(b.rows[i]);
          } catch (e) {
            errors.push({
              row: i + 2,
              message: e.message
            });
            continue;
          }
          if (await db.prepare('SELECT id FROM students WHERE nis=?').get(vals[0])) {
            skipped++;
            continue;
          }
          await db.prepare('INSERT OR IGNORE INTO classes(name) VALUES(?)').run(vals[3]);
          await db.prepare('INSERT INTO students(nis,nisn,name,class,token) VALUES(?,?,?,?,?)').run(...vals, token());
          inserted++;
        }
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK');
        throw e;
      }
      await auditAccount(actor.login, 'Impor murid: ' + inserted + ' baru, ' + skipped + ' dilewati', 'Data murid');
      return json(res, 200, {
        inserted,
        skipped,
        errors
      });
    }
    if (p === '/api/students' && m === 'GET') return json(res, 200, scoped(actor, await db.prepare(actor.role === 'admin' ? 'SELECT id,nis,nisn,name,class,active FROM students ORDER BY class,name' : 'SELECT id,nis,name,class,active FROM students ORDER BY class,name').all()));
    if (p === '/api/students' && m === 'POST') {
      const b = await read(req);
      const vals = studentInput(b);
      const photo = imageData(b.photo ?? '');
      await db.prepare('INSERT OR IGNORE INTO classes(name) VALUES(?)').run(vals[3]);
      const r = await db.prepare('INSERT INTO students(nis,nisn,name,class,token,active,photo) VALUES(?,?,?,?,?,?,?)').run(...vals, token(), b.active === false ? 0 : 1, photo);
      return json(res, 201, {
        id: Number(r.lastInsertRowid)
      });
    }
    // Bulk delete only explicitly reviewed rows; all-or-nothing, with the same history protection as individual removal.
    if (p === '/api/students/bulk-delete' && m === 'POST') {
      if (actor.role !== 'admin') return err(res, 403, 'Hanya administrator yang dapat menghapus murid.');
      const b = await read(req);
      if (b.confirm !== 'HAPUS' || !Array.isArray(b.rows) || b.rows.length < 1 || b.rows.length > 100 ||
          b.rows.some(r => !r || typeof r !== 'object' || !Number.isInteger(r.id) || r.id < 1 || r.id > 2147483647 ||
            typeof r.nis !== 'string' || !r.nis || r.nis.length > 30 ||
            typeof r.name !== 'string' || !r.name || r.name.length > 100 ||
            typeof r.class !== 'string' || !r.class || r.class.length > 40))
        return err(res, 400, 'Pilih 1–100 murid dan konfirmasi penghapusan yang valid.');
      const ids = b.rows.map(r => r.id);
      if (new Set(ids).size !== ids.length) return err(res, 400, 'Pilihan murid tidak boleh ganda.');
      const marks = ids.map(() => '?').join(',');
      const noHistory = 'NOT EXISTS (SELECT 1 FROM attendance WHERE student_id=s.id) AND NOT EXISTS (SELECT 1 FROM attendance_absence WHERE student_id=s.id) AND NOT EXISTS (SELECT 1 FROM attendance_audit WHERE student_id=s.id) AND NOT EXISTS (SELECT 1 FROM library_loans WHERE student_id=s.id)';
      const actual = await db.prepare(`SELECT s.id,s.nis,s.name,s.class,(${noHistory}) AS removable
        FROM students s WHERE s.id IN (${marks}) ORDER BY s.id FOR UPDATE OF s`).all(...ids);
      const byId = new Map(actual.map(r => [r.id,r]));
      const blocked = [];
      for (const r of b.rows) {
        const x = byId.get(r.id);
        const label = r.name + ' (NIS ' + r.nis + ', ' + r.class + ')';
        if (!x || x.nis !== r.nis || x.name !== r.name || x.class !== r.class) {
          blocked.push(label + ': data sudah berubah atau tidak ditemukan; muat ulang daftar.');
        } else if (!x.removable) blocked.push(label + ': memiliki riwayat; gunakan Edit → Status Tidak aktif.');
      }
      if (blocked.length) return err(res, 409, 'Tidak ada murid yang dihapus. Periksa pilihan:\n' + blocked.join('\n'));
      await db.exec('BEGIN');
      try {
        const deleted = await db.prepare(`DELETE FROM students AS s WHERE s.id IN (${marks}) AND ${noHistory} RETURNING id`).all(...ids);
        if (deleted.length !== ids.length) {
          await db.exec('ROLLBACK');
          return err(res, 409, 'Tidak ada murid yang dihapus. Data atau riwayat berubah; muat ulang daftar dan periksa pilihan.');
        }
        const at = new Date().toISOString();
        await db.prepare('INSERT INTO account_audit(actor,action,target,at) VALUES ' + ids.map(() => '(?,?,?,?)').join(','))
          .run(...ids.flatMap(id => [actor.login,'Hapus murid tanpa riwayat','ID murid ' + id,at]));
        await db.exec('COMMIT');
        return json(res, 200, {ok:true, deleted:ids, count:ids.length});
      } catch (e) {
        await db.exec('ROLLBACK');
        if (e.code === '23503') return err(res, 409, 'Tidak ada murid yang dihapus. Ada riwayat terkait; gunakan Edit → Status Tidak aktif.');
        throw e;
      }
    }
    let match = p.match(/^\/api\/students\/(\d+)(?:\/(card|rotate))?$/);
    if (match) {
      const id = Number(match[1]);
      const s = await db.prepare('SELECT * FROM students WHERE id=?').get(id);
      if (!s) return err(res, 404, 'Murid tidak ditemukan.');
      if (!match[2] && m === 'DELETE') {
        if (actor.role !== 'admin') return err(res, 403, 'Hanya administrator yang dapat menghapus murid.');
        // Only unused records can be removed. Never cascade-delete attendance or loan history.
        const removed = await db.prepare(`DELETE FROM students AS s WHERE s.id=?
          AND NOT EXISTS (SELECT 1 FROM attendance WHERE student_id=s.id)
          AND NOT EXISTS (SELECT 1 FROM attendance_absence WHERE student_id=s.id)
          AND NOT EXISTS (SELECT 1 FROM attendance_audit WHERE student_id=s.id)
          AND NOT EXISTS (SELECT 1 FROM library_loans WHERE student_id=s.id)`).run(id);
        if (removed.changes !== 1) return err(res, 409, 'Murid memiliki riwayat presensi, koreksi, atau peminjaman. Gunakan Edit → Status Tidak aktif agar riwayat tetap tersimpan.');
        await auditAccount(actor.login, 'Hapus murid tanpa riwayat', 'ID murid ' + id);
        return json(res, 200, {ok: true});
      }
      if (!match[2] && m === 'PUT') {
        const b = await read(req);
        const vals = studentInput(b);
        const photo = b.photo === undefined ? s.photo : imageData(b.photo);
        await db.prepare('INSERT OR IGNORE INTO classes(name) VALUES(?)').run(vals[3]);
        await db.prepare('UPDATE students SET nis=?,nisn=?,name=?,class=?,active=?,photo=? WHERE id=?').run(...vals, b.active === false ? 0 : 1, photo, id);
        return json(res, 200, {
          ok: true
        });
      }
      if (match[2] === 'rotate' && m === 'POST') {
        await db.prepare('UPDATE students SET token=? WHERE id=?').run(token(), id);
        return json(res, 200, {
          ok: true
        });
      }
      if (match[2] === 'card' && m === 'GET') {
        let qr = null;
        try {
          qr = await require('qrcode').toDataURL(s.token, {
            width: 320,
            margin: 4,
            errorCorrectionLevel: 'M'
          });
        } catch (e) {
          if (e.code !== 'MODULE_NOT_FOUND') throw e;
        }
        return json(res, 200, {
          ...s,
          qr,
          settings: await getSettings()
        });
      }
    }
    if (p === '/api/attendance-rules' && m === 'GET') return json(res, 200, {
      day: today(),
      current: await ruleFor(today()),
      rules: await db.prepare('SELECT * FROM attendance_rules ORDER BY effective_day DESC').all()
    });
    if (p === '/api/attendance-rules' && m === 'PUT') {
      const b = await read(req),
        day = b.day,
        start = b.start,
        end = b.end;
      if (typeof day !== 'string' || !validDay(day) || day < today() || !isClock(start) || !isClock(end) || start >= end) return err(res, 400, 'Tanggal berlaku minimal hari ini; jam pulang harus sesudah jam masuk.');
      await db.prepare('INSERT INTO attendance_rules VALUES(?,?,?) ON CONFLICT(effective_day) DO UPDATE SET start_time=excluded.start_time,end_time=excluded.end_time').run(day, start, end);
      return json(res, 200, {
        ok: true
      });
    }
    if (p === '/api/attendance-correction' && m === 'PUT') {
      const b = await read(req),
        id = Number(b.id),
        day = b.day,
        status = b.status,
        reason = String(b.reason || '').trim();
      if (!Number.isSafeInteger(id) || id < 1 || typeof day !== 'string' || !validDay(day) || day > today() || !['Hadir', 'Izin', 'Sakit', 'Alpa', 'Belum tercatat'].includes(status) || reason.length < 5 || reason.length > 300) return err(res, 400, 'Periksa tanggal, status, murid, dan alasan (5–300 karakter).');
      const student = await db.prepare('SELECT id,active FROM students WHERE id=?').get(id);
      if (!student) return err(res, 404, 'Murid tidak ditemukan.');
      const before = await stateFor(id, day);
      if (!student.active && !before.arrival && !before.absence) return err(res, 409, 'Murid tidak aktif tanpa catatan pada tanggal ini.');
      let arrival = null,
        departure = null,
        absence = null;
      if (status === 'Hadir') {
        arrival = normalizeClock(b.arrival);
        departure = b.departure ? normalizeClock(b.departure) : null;
        if (!arrival || b.departure && !departure || departure && departure < arrival) return err(res, 400, 'Isi jam datang yang valid; jam pulang tidak boleh lebih awal.');
        if (day === today() && (arrival > timeFmt.format(new Date()) || departure && departure > timeFmt.format(new Date()))) return err(res, 400, 'Jam presensi hari ini tidak boleh di masa depan.');
      } else {
        if (b.arrival || b.departure) return err(res, 400, 'Kosongkan jam datang/pulang untuk status tanpa kehadiran.');
        if (status !== 'Belum tercatat') absence = status;
      }
      const after = {
        arrival,
        departure,
        absence
      };
      if (JSON.stringify(before) === JSON.stringify(after)) return err(res, 409, 'Tidak ada perubahan presensi.');
      await db.exec('BEGIN IMMEDIATE');
      try {
        await db.prepare('DELETE FROM attendance WHERE student_id=? AND day=?').run(id, day);
        await db.prepare('DELETE FROM attendance_absence WHERE student_id=? AND day=?').run(id, day);
        if (arrival) await db.prepare('INSERT INTO attendance VALUES(?,?,?,?)').run(id, day, arrival, departure);
        if (absence) await db.prepare('INSERT INTO attendance_absence VALUES(?,?,?)').run(id, day, absence);
        await db.prepare('INSERT INTO attendance_audit(student_id,day,actor,changed_at,reason,before_json,after_json) VALUES(?,?,?,?,?,?,?)').run(id, day, actor.login, new Date().toISOString(), reason, JSON.stringify(before), JSON.stringify(after));
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK');
        throw e;
      }
      return json(res, 200, {
        ok: true
      });
    }
    if (p === '/api/attendance-audit' && m === 'GET') {
      if (actor.role !== 'admin') return json(res, 200, []);
      const day = u.searchParams.get('day') || today();
      if (!validDay(day)) return err(res, 400, 'Tanggal tidak valid.');
      return json(res, 200, (await db.prepare('SELECT a.id,a.day,a.actor,a.changed_at,a.reason,a.before_json,a.after_json,s.name,s.nis FROM attendance_audit a JOIN students s ON s.id=a.student_id WHERE a.day=? ORDER BY a.id DESC LIMIT 500').all(day)).map(r => ({
        ...r,
        before: JSON.parse(r.before_json),
        after: JSON.parse(r.after_json)
      })));
    }
    if (p === '/api/scan' && m === 'POST') {
      const b = await read(req),
        mode = b.mode,
        code = String(b.code || '').trim();
      if (!['arrival', 'departure'].includes(mode)) return err(res, 400, 'Pilih mode datang atau pulang.');
      if (!/^SIAP2-[a-f0-9]{36}$/.test(code)) return err(res, 400, 'QR tidak dikenali. Gunakan kartu yang dibuat oleh SIAP.');
      const s = await db.prepare('SELECT id,name,nis,class,active FROM students WHERE token=?').get(code);
      if (!s || !s.active) return err(res, 404, 'Kartu tidak terdaftar atau tidak aktif.');
      const now = new Date(),
        day = dateFmt.format(now),
        time = timeFmt.format(now);
      const a = await db.prepare('SELECT * FROM attendance WHERE student_id=? AND day=?').get(s.id, day);
      const rule = await ruleFor(day);
      if (await db.prepare('SELECT status FROM attendance_absence WHERE student_id=? AND day=?').get(s.id, day)) return err(res, 409, 'Status ketidakhadiran sudah tercatat. Minta admin melakukan koreksi sebelum scan.');
      if (mode === 'arrival') {
        if (a) return json(res, 200, {
          status: 'duplicate',
          message: 'Kedatangan sudah tercatat.',
          student: s,
          time: a.arrival,
          day,
          classification: labels(a, rule).arrival_status
        });
        await db.prepare('INSERT INTO attendance(student_id,day,arrival) VALUES(?,?,?)').run(s.id, day, time);
      } else {
        if (!a) return err(res, 409, 'Kedatangan belum tercatat hari ini.');
        if (a.departure) return json(res, 200, {
          status: 'duplicate',
          message: 'Kepulangan sudah tercatat.',
          student: s,
          time: a.departure,
          day,
          classification: labels(a, rule).departure_status
        });
        await db.prepare('UPDATE attendance SET departure=? WHERE student_id=? AND day=?').run(time, s.id, day);
      }
      return json(res, 200, {
        status: 'saved',
        message: mode === 'arrival' ? 'Kedatangan berhasil dicatat.' : 'Kepulangan berhasil dicatat.',
        student: s,
        time,
        day,
        classification: mode === 'arrival' ? labels({
          arrival: time
        }, rule).arrival_status : labels({
          departure: time
        }, rule).departure_status
      });
    }
    // One class/month, read-only. Use current roster and actual recorded statuses.
    // Never fetch another teacher's class or infer absence from missing records.
    if (p === '/api/attendance-calendar' && m === 'GET') {
      const now = today(), month = u.searchParams.get('month') || now.slice(0, 7), daysMode = u.searchParams.get('days') || 'all';
      let cl = u.searchParams.get('class') || '';
      if (!/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month) || month > now.slice(0,7) || !['all','weekdays'].includes(daysMode) || cl.length > 40)
        return err(res, 400, 'Bulan atau filter kalender tidak valid.');
      if (actor.role === 'teacher') {
        if (!actor.class_name || (cl && cl !== actor.class_name)) return err(res, 403, 'Rombel di luar hak akses.');
      }
      if (!cl) {
        const classes = actor.role === 'teacher' ? [actor.class_name] : (await db.prepare('SELECT name FROM classes ORDER BY name').all()).map(r=>r.name);
        return json(res, 200, {today:now, month, classes});
      }
      if (!(await db.prepare('SELECT name FROM classes WHERE name=?').get(cl))) return err(res, 404, 'Rombel tidak ditemukan.');
      const start = month+'-01';
      const last = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5,7)), 0)).toISOString().slice(0,10);
      const end = last < now ? last : now;
      const dates=[];
      for(let time=Date.parse(start);time<=Date.parse(last);time+=86400000){
        const d=new Date(time),day=d.toISOString().slice(0,10),weekend=d.getUTCDay()===0||d.getUTCDay()===6;
        dates.push({day, counted:day<=now&&(daysMode==='all'||!weekend)});
      }
      const roster = await db.prepare(`SELECT s.id,s.nis,s.name,s.active FROM students s
        WHERE s.class=? AND (s.active=1 OR EXISTS(SELECT 1 FROM attendance a WHERE a.student_id=s.id AND a.day>=? AND a.day<=?)
        OR EXISTS(SELECT 1 FROM attendance_absence b WHERE b.student_id=s.id AND b.day>=? AND b.day<=?))
        ORDER BY s.name,s.id LIMIT 301`).all(cl,start,end,start,end);
      if(roster.length>300)return err(res,409,'Kalender dibatasi 300 murid per rombel.');
      const attendance = await db.prepare('SELECT a.student_id,a.day,a.arrival FROM attendance a JOIN students s ON s.id=a.student_id WHERE s.class=? AND a.day>=? AND a.day<=?').all(cl,start,end);
      const absence = await db.prepare('SELECT a.student_id,a.day,a.status FROM attendance_absence a JOIN students s ON s.id=a.student_id WHERE s.class=? AND a.day>=? AND a.day<=?').all(cl,start,end);
      const at=new Map(attendance.map(r=>[r.student_id+'|'+r.day,r.arrival]));
      const ab=new Map(absence.map(r=>[r.student_id+'|'+r.day,r.status]));
      const rows=[];
      for(const s of roster){
        const totals={H:0,S:0,I:0,A:0,U:0}, cells=dates.map(d=>{
          if(!d.counted)return null;
          const key=s.id+'|'+d.day, a=at.get(key), b=ab.get(key);
          if(!s.active&&!a&&!b)return null;
          // Match recap's precedence: a recorded arrival is present.
          const status=a?'H':b==='Sakit'?'S':b==='Izin'?'I':b==='Alpa'?'A':'U';
          totals[status]++;
          return status;
        });
        if(s.active||cells.some(x=>x!==null))rows.push({nis:s.nis,name:s.name,active:!!s.active,cells,totals});
      }
      return json(res, 200, {today:now,month,className:cl,daysMode,dates,rows});
    }
    if ((p === '/api/recap' || p === '/api/recap-export') && m === 'GET') {
      const q = recapParams(u);
      if (!q) return err(res, 400, 'Pilih rentang tanggal valid, tidak lebih dari 366 hari, dan tidak melewati hari ini.');
      if (actor.role === 'teacher') {
        if (q.cl && q.cl !== actor.class_name) return err(res, 403, 'Rombel di luar hak akses.');
        q.cl = actor.class_name;
        if (!q.cl) return err(res, 403, 'Rombel belum ditentukan.');
        if (q.id && !(await db.prepare('SELECT id FROM students WHERE id=? AND class=?').get(Number(q.id), q.cl))) return err(res, 403, 'Murid di luar hak akses.');
      }
      const data = await recap(q);
      if (p === '/api/recap') return json(res, 200, data);
      const type = u.searchParams.get('type') || 'students';
      if (!['students', 'classes', 'daily'].includes(type)) return err(res, 400, 'Jenis rekap tidak valid.');
      const keys = ['days', 'present', 'onTime', 'late', 'noRule', 'departed', 'early', 'missingDeparture', 'izin', 'sakit', 'alpa', 'unrecorded', 'verified', 'rate', 'coverage'];
      const titles = ['Hari-murid dalam rekap', 'Hadir', 'Tepat waktu', 'Terlambat', 'Hadir tanpa jadwal', 'Sudah pulang', 'Pulang awal', 'Belum scan pulang', 'Izin', 'Sakit', 'Alpa', 'Belum tercatat', 'Terverifikasi', 'Persentase hadir (%)', 'Kelengkapan pencatatan (%)'];
      const idKeys = type === 'students' ? ['nis', 'name', 'class'] : type === 'classes' ? ['class'] : ['day'];
      const idTitles = type === 'students' ? ['NIS', 'Nama', 'Rombel'] : type === 'classes' ? ['Rombel'] : ['Tanggal'];
      const csv = [['Mulai', 'Sampai', 'Pilihan hari', ...idTitles, ...titles], ...data[type].map(r => [q.start, q.end, q.daysMode === 'all' ? 'Semua hari' : 'Senin–Jumat', ...idKeys.map(k => r[k]), ...keys.map(k => r[k])])].map(r => r.map(csvCell).join(',')).join('\r\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="rekap-${type}-${q.start}-${q.end}.csv"`
      });
      return res.end('\ufeff' + csv);
    }
    if ((p === '/api/report' || p === '/api/export') && m === 'GET') {
      const day = u.searchParams.get('day') || today();
      if (!validDay(day)) return err(res, 400, 'Tanggal tidak valid.');
      const rows = scoped(actor, await report(day));
      if (p === '/api/report') return json(res, 200, {
        day,
        rows,
        rule: await ruleFor(day)
      });
      const csv = [['Tanggal', 'NIS', 'Nama', 'Kelas', 'Datang (WITA)', 'Pulang (WITA)', 'Status datang', 'Status pulang'], ...rows.map(r => [day, r.nis, r.name, r.class, r.arrival, r.departure, r.arrival_status, r.departure_status])].map(row => row.map(csvCell).join(',')).join('\r\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="presensi-${day}.csv"`
      });
      return res.end('\ufeff' + csv);
    }
    return err(res, 404, 'Tidak ditemukan');
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.destroy();
    if (e instanceof InputError) return err(res, e.status, e.message);
    if (e.code === '23505') return err(res, 409, 'NIS atau nama rombel sudah terdaftar.');
    if (e.code === '23503' && m === 'DELETE' && /^\/api\/students\/\d+$/.test(p)) return err(res, 409, 'Murid memiliki riwayat yang terkait. Gunakan Edit → Status Tidak aktif.');
    if (e.code === '55P03' || e.code === '57014') return err(res, 503, 'Server sedang sibuk. Coba kembali sebentar.');
    if (e instanceof SyntaxError) return err(res, 400, 'Format permintaan tidak valid.');
    if (typeof e.message === 'string' && e.message.startsWith('Isi ')) return err(res, 400, e.message);
    console.error('Kesalahan server:', e.code || e.name);
    return err(res, 500, 'Terjadi kesalahan pada server.');
  }
}
module.exports = {
  route
};
