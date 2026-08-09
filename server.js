const express = require('express');
const cookieSession = require('cookie-session');
const path = require('path');
const store = require('./store');

const app = express();
const PORT = process.env.PORT || 8080;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/assets', express.static(path.join(__dirname, 'assets')));

app.use(
  cookieSession({
    name: 'pu_session',
    keys: [process.env.SESSION_SECRET || 'paired-up-dev-secret'],
    maxAge: 30 * 24 * 60 * 60 * 1000,
  })
);

function currentUser(req) {
  if (!req.session || !req.session.userId) return null;
  return store.getUser(req.session.userId);
}

app.use((req, res, next) => {
  res.locals.user = currentUser(req);
  next();
});

function requireAuth(req, res, next) {
  if (!res.locals.user) return res.redirect('/anmelden');
  next();
}

const FREQ_LABEL = { taeglich: 'täglich', woechentlich: 'wöchentlich' };
const RESULT_LABEL = { erreicht: 'erreicht', nicht_erreicht: 'nicht erreicht' };

function fmtDate(d) {
  return new Date(d).toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

app.locals.FREQ_LABEL = FREQ_LABEL;
app.locals.RESULT_LABEL = RESULT_LABEL;
app.locals.fmtDate = fmtDate;

// ---------- Landing ----------
app.get('/', (req, res) => {
  if (res.locals.user) return res.redirect('/dashboard');
  res.render('landing');
});

// ---------- Auth ----------
app.get('/registrieren', (req, res) => {
  if (res.locals.user) return res.redirect('/dashboard');
  res.render('registrieren', { error: null, name: '', email: '' });
});

app.post('/registrieren', (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password || password.length < 6) {
      return res.render('registrieren', {
        error:
          'Bitte Name, E-Mail und ein Passwort mit mindestens 6 Zeichen angeben.',
        name: name || '',
        email: email || '',
      });
    }
    if (store.findUserByEmail(email)) {
      return res.render('registrieren', {
        error: 'Diese E-Mail-Adresse ist bereits registriert.',
        name,
        email,
      });
    }
    const user = store.createUser({ name: name.trim(), email, password });
    req.session.userId = user.id;
    res.redirect('/dashboard');
  } catch (err) {
    console.error('Registrierung fehlgeschlagen', err);
    res.render('registrieren', {
      error: 'Da ist etwas schiefgelaufen. Bitte nochmal versuchen.',
      name: req.body.name || '',
      email: req.body.email || '',
    });
  }
});

app.get('/anmelden', (req, res) => {
  if (res.locals.user) return res.redirect('/dashboard');
  res.render('anmelden', { error: null, email: '' });
});

app.post('/anmelden', (req, res) => {
  try {
    const { email, password } = req.body;
    const user = store.findUserByEmail(email || '');
    const bcrypt = require('bcryptjs');
    if (!user || !bcrypt.compareSync(password || '', user.passwordHash)) {
      return res.render('anmelden', {
        error: 'E-Mail oder Passwort ist falsch.',
        email: email || '',
      });
    }
    req.session.userId = user.id;
    res.redirect('/dashboard');
  } catch (err) {
    console.error('Anmeldung fehlgeschlagen', err);
    res.render('anmelden', {
      error: 'Da ist etwas schiefgelaufen. Bitte nochmal versuchen.',
      email: req.body.email || '',
    });
  }
});

app.post('/abmelden', (req, res) => {
  req.session = null;
  res.redirect('/');
});

// ---------- Dashboard ----------
app.get('/dashboard', requireAuth, (req, res) => {
  try {
    const me = res.locals.user;
    const myPartnerships = store.partnershipsFor(me.id).map((p) => {
      const otherId = store.otherUserId(p, me.id);
      const other = store.getUser(otherId);
      const myGoal = p.goals[me.id] || null;
      const theirGoal = p.goals[otherId] || null;
      let checkinDue = false;
      if (theirGoal && theirGoal.status === 'aktiv') {
        const period = store.periodKey(theirGoal.frequency);
        checkinDue = !store.checkinForPeriod(p.id, otherId, period);
      }
      return { partnership: p, other, myGoal, theirGoal, checkinDue };
    });
    const incoming = store.incomingRequestsFor(me.id).map((r) => ({
      request: r,
      from: store.getUser(r.fromId),
    }));
    const outgoing = store.outgoingRequestsFor(me.id).map((r) => ({
      request: r,
      to: store.getUser(r.toId),
    }));
    res.render('dashboard', { myPartnerships, incoming, outgoing });
  } catch (err) {
    console.error('Dashboard-Fehler', err);
    res.status(500).send('Etwas ist schiefgelaufen. Bitte Seite neu laden.');
  }
});

// ---------- Community ----------
app.get('/community', requireAuth, (req, res) => {
  try {
    const me = res.locals.user;
    const others = store.allUsersExcept(me.id).map((u) => ({
      user: u,
      relation: store.relationStatusBetween(me.id, u.id),
    }));
    res.render('community', { others });
  } catch (err) {
    console.error('Community-Fehler', err);
    res.status(500).send('Etwas ist schiefgelaufen. Bitte Seite neu laden.');
  }
});

app.post('/community/anfrage/:userId', requireAuth, (req, res) => {
  try {
    const me = res.locals.user;
    const targetId = req.params.userId;
    const target = store.getUser(targetId);
    if (!target || targetId === me.id) return res.redirect('/community');
    if (store.relationStatusBetween(me.id, targetId)) {
      return res.redirect('/community');
    }
    store.createRequest(me.id, targetId);
    res.redirect('/community');
  } catch (err) {
    console.error('Anfrage-Fehler', err);
    res.redirect('/community');
  }
});

// ---------- Requests ----------
app.post('/anfragen/:id/annehmen', requireAuth, (req, res) => {
  try {
    const me = res.locals.user;
    const r = store.getRequest(req.params.id);
    if (!r || r.toId !== me.id || r.status !== 'offen') {
      return res.redirect('/dashboard');
    }
    const partnership = store.acceptRequest(r.id);
    res.redirect(`/partnerschaft/${partnership.id}`);
  } catch (err) {
    console.error('Annehmen-Fehler', err);
    res.redirect('/dashboard');
  }
});

app.post('/anfragen/:id/ablehnen', requireAuth, (req, res) => {
  try {
    const me = res.locals.user;
    const r = store.getRequest(req.params.id);
    if (!r || r.toId !== me.id || r.status !== 'offen') {
      return res.redirect('/dashboard');
    }
    store.declineRequest(r.id);
    res.redirect('/dashboard');
  } catch (err) {
    console.error('Ablehnen-Fehler', err);
    res.redirect('/dashboard');
  }
});

// ---------- Partnership detail ----------
app.get('/partnerschaft/:id', requireAuth, (req, res) => {
  try {
    const me = res.locals.user;
    const p = store.getPartnership(req.params.id);
    if (!p || (p.userA !== me.id && p.userB !== me.id)) {
      return res.status(404).send('Partnerschaft nicht gefunden.');
    }
    const otherId = store.otherUserId(p, me.id);
    const other = store.getUser(otherId);
    const myGoal = p.goals[me.id] || null;
    const theirGoal = p.goals[otherId] || null;
    const myGoalCheckins = myGoal ? store.checkinsFor(p.id, me.id) : [];
    const theirGoalCheckins = theirGoal
      ? store.checkinsFor(p.id, otherId)
      : [];
    let theirGoalDuePeriod = null;
    if (theirGoal && theirGoal.status === 'aktiv') {
      const period = store.periodKey(theirGoal.frequency);
      if (!store.checkinForPeriod(p.id, otherId, period)) {
        theirGoalDuePeriod = period;
      }
    }
    res.render('partnerschaft', {
      p,
      other,
      myGoal,
      theirGoal,
      myGoalCheckins,
      theirGoalCheckins,
      theirGoalDuePeriod,
      error: null,
    });
  } catch (err) {
    console.error('Partnerschaft-Fehler', err);
    res.status(500).send('Etwas ist schiefgelaufen. Bitte Seite neu laden.');
  }
});

app.post('/partnerschaft/:id/ziel', requireAuth, (req, res) => {
  try {
    const me = res.locals.user;
    const p = store.getPartnership(req.params.id);
    if (!p || (p.userA !== me.id && p.userB !== me.id)) {
      return res.status(404).send('Partnerschaft nicht gefunden.');
    }
    const { title, frequency, strafe } = req.body;
    if (!title || !strafe || !['taeglich', 'woechentlich'].includes(frequency)) {
      return res.redirect(`/partnerschaft/${p.id}`);
    }
    store.setGoal(p.id, me.id, {
      title: title.trim(),
      frequency,
      strafe: strafe.trim(),
    });
    res.redirect(`/partnerschaft/${p.id}`);
  } catch (err) {
    console.error('Ziel-Fehler', err);
    res.redirect(`/partnerschaft/${req.params.id}`);
  }
});

app.post('/partnerschaft/:id/ziel/bestaetigen', requireAuth, (req, res) => {
  try {
    const me = res.locals.user;
    const p = store.getPartnership(req.params.id);
    if (!p || (p.userA !== me.id && p.userB !== me.id)) {
      return res.status(404).send('Partnerschaft nicht gefunden.');
    }
    const otherId = store.otherUserId(p, me.id);
    // only the OTHER person (the accountability partner) confirms the goal
    if (p.goals[otherId] && p.goals[otherId].status === 'vorschlag') {
      store.confirmGoal(p.id, otherId);
    }
    res.redirect(`/partnerschaft/${p.id}`);
  } catch (err) {
    console.error('Bestaetigen-Fehler', err);
    res.redirect(`/partnerschaft/${req.params.id}`);
  }
});

app.post('/partnerschaft/:id/checkin', requireAuth, (req, res) => {
  try {
    const me = res.locals.user;
    const p = store.getPartnership(req.params.id);
    if (!p || (p.userA !== me.id && p.userB !== me.id)) {
      return res.status(404).send('Partnerschaft nicht gefunden.');
    }
    const otherId = store.otherUserId(p, me.id);
    const goal = p.goals[otherId];
    const { result, comment } = req.body;
    if (
      !goal ||
      goal.status !== 'aktiv' ||
      !['erreicht', 'nicht_erreicht'].includes(result)
    ) {
      return res.redirect(`/partnerschaft/${p.id}`);
    }
    const period = store.periodKey(goal.frequency);
    if (store.checkinForPeriod(p.id, otherId, period)) {
      return res.redirect(`/partnerschaft/${p.id}`);
    }
    store.addCheckin({
      partnershipId: p.id,
      ownerId: otherId,
      byId: me.id,
      result,
      comment,
    });
    res.redirect(`/partnerschaft/${p.id}`);
  } catch (err) {
    console.error('Checkin-Fehler', err);
    res.redirect(`/partnerschaft/${req.params.id}`);
  }
});

app.use((req, res) => {
  res.status(404).render('404');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`paired up läuft auf Port ${PORT}`);
});
