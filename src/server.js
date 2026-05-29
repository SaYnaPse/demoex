const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const path = require('path');
const db = require('./db');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(session({
  secret: process.env.SESSION_SECRET || 'demo_secret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 4 },
}));

app.use((req, res, next) => {
  res.locals.user = req.session.user || null;
  res.locals.isAdmin = Boolean(req.session.isAdmin);
  res.locals.message = req.session.message || null;
  delete req.session.message;
  next();
});

const loginRegex = /^[А-Яа-яЁё]{6,}$/;
const phoneRegex = /^\+7\(\d{3}\)-\d{3}-\d{2}-\d{2}$/;
const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const statusNames = {
  new: 'Новое',
  visited: 'Посещение состоялось',
  cancelled: 'Отменено',
};

function setMessage(req, text, type = 'ok') {
  req.session.message = { text, type };
}

function requireUser(req, res, next) {
  if (!req.session.user) {
    setMessage(req, 'Сначала войдите в систему.', 'bad');
    return res.redirect('/login');
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) {
    setMessage(req, 'Доступ только для администратора.', 'bad');
    return res.redirect('/login');
  }
  next();
}

function validateRegistration(body) {
  const errors = [];
  if (!loginRegex.test(body.login || '')) errors.push('Логин должен быть на кириллице и не короче 6 символов.');
  if (!body.password || body.password.length < 6) errors.push('Пароль должен быть не короче 6 символов.');
  if (!body.first_name || !body.last_name) errors.push('Имя и фамилия обязательны.');
  if (!phoneRegex.test(body.phone || '')) errors.push('Телефон должен быть в формате +7(XXX)-XXX-XX-XX.');
  if (!emailRegex.test(body.email || '')) errors.push('Введите корректную электронную почту.');
  return errors;
}

function validateBooking(body) {
  const errors = [];
  const date = body.booking_date;
  const time = body.booking_time;
  const guests = Number(body.guests);

  if (!date) errors.push('Укажите дату.');
  if (!time) errors.push('Укажите время.');
  if (!Number.isInteger(guests) || guests < 1 || guests > 10) errors.push('Количество гостей должно быть от 1 до 10.');
  if (!phoneRegex.test(body.contact_phone || '')) errors.push('Телефон должен быть в формате +7(XXX)-XXX-XX-XX.');

  if (date && time) {
    const selected = new Date(`${date}T${time}:00`);
    if (Number.isNaN(selected.getTime()) || selected < new Date()) {
      errors.push('Нельзя создать бронирование на прошедшие дату и время.');
    }
  }
  return errors;
}

app.get('/', (req, res) => {
  if (req.session.isAdmin) return res.redirect('/admin');
  if (req.session.user) return res.redirect('/bookings');
  res.render('index');
});

app.get('/register', (req, res) => {
  res.render('register', { values: {}, errors: [] });
});

app.post('/register', async (req, res) => {
  const errors = validateRegistration(req.body);
  if (errors.length) return res.status(400).render('register', { values: req.body, errors });

  try {
    const passwordHash = await bcrypt.hash(req.body.password, 10);
    const result = await db.query(
      `INSERT INTO users (login, password_hash, first_name, last_name, phone, email)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, login, first_name, last_name, phone, email`,
      [req.body.login, passwordHash, req.body.first_name, req.body.last_name, req.body.phone, req.body.email]
    );
    req.session.user = result.rows[0];
    setMessage(req, 'Регистрация выполнена успешно.');
    res.redirect('/bookings');
  } catch (error) {
    const message = error.code === '23505'
      ? 'Пользователь с таким логином или почтой уже существует.'
      : 'Ошибка регистрации. Проверьте введенные данные.';
    res.status(400).render('register', { values: req.body, errors: [message] });
  }
});

app.get('/login', (req, res) => {
  res.render('login', { values: {}, errors: [] });
});

app.post('/login', async (req, res) => {
  const { login, password } = req.body;

  if (login === 'admin' && password === 'restaurant') {
    req.session.user = null;
    req.session.isAdmin = true;
    setMessage(req, 'Вы вошли как администратор.');
    return res.redirect('/admin');
  }

  try {
    const result = await db.query('SELECT * FROM users WHERE login = $1', [login]);
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).render('login', { values: req.body, errors: ['Неверный логин или пароль.'] });
    }

    req.session.isAdmin = false;
    req.session.user = {
      id: user.id,
      login: user.login,
      first_name: user.first_name,
      last_name: user.last_name,
      phone: user.phone,
      email: user.email,
    };
    setMessage(req, 'Авторизация выполнена успешно.');
    res.redirect('/bookings');
  } catch (error) {
    res.status(500).render('login', { values: req.body, errors: ['Ошибка авторизации.'] });
  }
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

app.get('/bookings', requireUser, async (req, res) => {
  const result = await db.query(
    `SELECT b.*, r.id AS review_id, r.rating, r.text AS review_text,
            CASE b.status
              WHEN 'new' THEN 'Новое'
              WHEN 'visited' THEN 'Посещение состоялось'
              WHEN 'cancelled' THEN 'Отменено'
            END AS status_title
     FROM bookings b
     LEFT JOIN reviews r ON r.booking_id = b.id
     WHERE b.user_id = $1
     ORDER BY b.booking_date DESC, b.booking_time DESC`,
    [req.session.user.id]
  );
  res.render('bookings', { bookings: result.rows });
});

app.get('/book', requireUser, (req, res) => {
  res.render('book', { values: { contact_phone: req.session.user.phone }, errors: [] });
});

app.post('/book', requireUser, async (req, res) => {
  const errors = validateBooking(req.body);
  if (errors.length) return res.status(400).render('book', { values: req.body, errors });

  await db.query(
    `INSERT INTO bookings (user_id, booking_date, booking_time, guests, contact_phone)
     VALUES ($1, $2, $3, $4, $5)`,
    [req.session.user.id, req.body.booking_date, req.body.booking_time, Number(req.body.guests), req.body.contact_phone]
  );
  setMessage(req, 'Заявка отправлена администратору.');
  res.redirect('/bookings');
});

app.get('/reviews/:bookingId', requireUser, async (req, res) => {
  const result = await db.query(
    `SELECT b.* FROM bookings b
     LEFT JOIN reviews r ON r.booking_id = b.id
     WHERE b.id = $1 AND b.user_id = $2 AND b.status = 'visited' AND r.id IS NULL`,
    [req.params.bookingId, req.session.user.id]
  );

  if (!result.rows[0]) {
    setMessage(req, 'Отзыв доступен только после посещения и только один раз.', 'bad');
    return res.redirect('/bookings');
  }
  res.render('review', { booking: result.rows[0], values: {}, errors: [] });
});

app.post('/reviews/:bookingId', requireUser, async (req, res) => {
  const rating = Number(req.body.rating);
  const text = (req.body.text || '').trim();
  const errors = [];
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) errors.push('Оценка должна быть от 1 до 5.');
  if (text.length < 5) errors.push('Текст отзыва должен быть не короче 5 символов.');

  const check = await db.query(
    `SELECT b.* FROM bookings b
     LEFT JOIN reviews r ON r.booking_id = b.id
     WHERE b.id = $1 AND b.user_id = $2 AND b.status = 'visited' AND r.id IS NULL`,
    [req.params.bookingId, req.session.user.id]
  );

  const booking = check.rows[0];
  if (!booking) {
    setMessage(req, 'Отзыв оставить нельзя.', 'bad');
    return res.redirect('/bookings');
  }
  if (errors.length) return res.status(400).render('review', { booking, values: req.body, errors });

  await db.query(
    `INSERT INTO reviews (booking_id, user_id, rating, text)
     VALUES ($1, $2, $3, $4)`,
    [booking.id, req.session.user.id, rating, text]
  );
  setMessage(req, 'Спасибо, отзыв сохранен.');
  res.redirect('/bookings');
});

app.get('/admin', requireAdmin, async (req, res) => {
  const conditions = [];
  const params = [];

  if (req.query.status && ['new', 'visited', 'cancelled'].includes(req.query.status)) {
    params.push(req.query.status);
    conditions.push(`b.status = $${params.length}`);
  }
  if (req.query.date) {
    params.push(req.query.date);
    conditions.push(`b.booking_date = $${params.length}`);
  }
  if (req.query.q) {
    params.push(`%${req.query.q}%`);
    conditions.push(`(u.login ILIKE $${params.length} OR u.first_name ILIKE $${params.length} OR u.last_name ILIKE $${params.length} OR b.contact_phone ILIKE $${params.length})`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await db.query(
    `SELECT b.*, u.login, u.first_name, u.last_name, u.email, u.phone,
            r.rating, r.text AS review_text,
            CASE b.status
              WHEN 'new' THEN 'Новое'
              WHEN 'visited' THEN 'Посещение состоялось'
              WHEN 'cancelled' THEN 'Отменено'
            END AS status_title
     FROM bookings b
     JOIN users u ON u.id = b.user_id
     LEFT JOIN reviews r ON r.booking_id = b.id
     ${where}
     ORDER BY b.created_at DESC`,
    params
  );

  res.render('admin', {
    bookings: result.rows,
    query: req.query,
    statusNames,
  });
});

app.post('/admin/bookings/:id/status', requireAdmin, async (req, res) => {
  const status = req.body.status;
  if (!['new', 'visited', 'cancelled'].includes(status)) {
    setMessage(req, 'Некорректный статус.', 'bad');
    return res.redirect('/admin');
  }

  await db.query('UPDATE bookings SET status = $1 WHERE id = $2', [status, req.params.id]);
  setMessage(req, `Статус изменен на «${statusNames[status]}».`);
  res.redirect('/admin');
});

app.use((req, res) => res.status(404).render('404'));

app.listen(PORT, () => {
  console.log(`Server started: http://localhost:${PORT}`);
});
