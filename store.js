// In-memory data store. Resets on every restart/deploy — there is no
// database on the free plan. Good enough for a working preview.

const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const users = new Map(); // id -> { id, name, email, passwordHash, createdAt }
const requests = new Map(); // id -> { id, fromId, toId, status, createdAt }
const partnerships = new Map(); // id -> { id, userA, userB, createdAt, goals: { [ownerId]: goal } }
const checkins = []; // { id, partnershipId, ownerId, period, result, comment, createdAt, byId }

function newId() {
  return crypto.randomBytes(8).toString('hex');
}

function createUser({ name, email, password }) {
  const id = newId();
  const user = {
    id,
    name,
    email: email.toLowerCase().trim(),
    passwordHash: bcrypt.hashSync(password, 10),
    createdAt: new Date(),
  };
  users.set(id, user);
  return user;
}

function findUserByEmail(email) {
  const target = email.toLowerCase().trim();
  for (const u of users.values()) {
    if (u.email === target) return u;
  }
  return null;
}

function getUser(id) {
  return users.get(id) || null;
}

function allUsersExcept(id) {
  return [...users.values()].filter((u) => u.id !== id);
}

function relationStatusBetween(userIdA, userIdB) {
  // returns 'partner' | 'pending_out' | 'pending_in' | null
  for (const p of partnerships.values()) {
    if (
      (p.userA === userIdA && p.userB === userIdB) ||
      (p.userA === userIdB && p.userB === userIdA)
    ) {
      return 'partner';
    }
  }
  for (const r of requests.values()) {
    if (r.status !== 'offen') continue;
    if (r.fromId === userIdA && r.toId === userIdB) return 'pending_out';
    if (r.fromId === userIdB && r.toId === userIdA) return 'pending_in';
  }
  return null;
}

function createRequest(fromId, toId) {
  const id = newId();
  const req = { id, fromId, toId, status: 'offen', createdAt: new Date() };
  requests.set(id, req);
  return req;
}

function getRequest(id) {
  return requests.get(id) || null;
}

function incomingRequestsFor(userId) {
  return [...requests.values()].filter(
    (r) => r.toId === userId && r.status === 'offen'
  );
}

function outgoingRequestsFor(userId) {
  return [...requests.values()].filter(
    (r) => r.fromId === userId && r.status === 'offen'
  );
}

function acceptRequest(id) {
  const r = requests.get(id);
  if (!r) return null;
  r.status = 'angenommen';
  const pid = newId();
  const partnership = {
    id: pid,
    userA: r.fromId,
    userB: r.toId,
    createdAt: new Date(),
    goals: {},
  };
  partnerships.set(pid, partnership);
  return partnership;
}

function declineRequest(id) {
  const r = requests.get(id);
  if (!r) return null;
  r.status = 'abgelehnt';
  return r;
}

function getPartnership(id) {
  return partnerships.get(id) || null;
}

function partnershipsFor(userId) {
  return [...partnerships.values()].filter(
    (p) => p.userA === userId || p.userB === userId
  );
}

function otherUserId(partnership, userId) {
  return partnership.userA === userId ? partnership.userB : partnership.userA;
}

function setGoal(partnershipId, ownerId, { title, frequency, strafe }) {
  const p = partnerships.get(partnershipId);
  if (!p) return null;
  p.goals[ownerId] = {
    title,
    frequency, // 'taeglich' | 'woechentlich'
    strafe,
    status: 'vorschlag', // 'vorschlag' -> 'aktiv'
    createdAt: new Date(),
  };
  return p.goals[ownerId];
}

function confirmGoal(partnershipId, ownerId) {
  const p = partnerships.get(partnershipId);
  if (!p || !p.goals[ownerId]) return null;
  p.goals[ownerId].status = 'aktiv';
  p.goals[ownerId].activatedAt = new Date();
  return p.goals[ownerId];
}

function periodKey(frequency, date = new Date()) {
  if (frequency === 'woechentlich') {
    const d = new Date(date);
    // ISO week key
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
    const week1 = new Date(d.getFullYear(), 0, 4);
    const weekNo =
      1 +
      Math.round(
        ((d.getTime() - week1.getTime()) / 86400000 -
          3 +
          ((week1.getDay() + 6) % 7)) /
          7
      );
    return `${d.getFullYear()}-W${weekNo}`;
  }
  // taeglich
  return date.toISOString().slice(0, 10);
}

function checkinsFor(partnershipId, ownerId) {
  return checkins
    .filter((c) => c.partnershipId === partnershipId && c.ownerId === ownerId)
    .sort((a, b) => b.createdAt - a.createdAt);
}

function checkinForPeriod(partnershipId, ownerId, period) {
  return checkins.find(
    (c) =>
      c.partnershipId === partnershipId &&
      c.ownerId === ownerId &&
      c.period === period
  );
}

function addCheckin({ partnershipId, ownerId, byId, result, comment }) {
  const goal = partnerships.get(partnershipId)?.goals[ownerId];
  const period = periodKey(goal.frequency);
  const entry = {
    id: newId(),
    partnershipId,
    ownerId,
    byId,
    period,
    result, // 'erreicht' | 'nicht_erreicht'
    comment: comment || '',
    createdAt: new Date(),
  };
  checkins.push(entry);
  return entry;
}

module.exports = {
  createUser,
  findUserByEmail,
  getUser,
  allUsersExcept,
  relationStatusBetween,
  createRequest,
  getRequest,
  incomingRequestsFor,
  outgoingRequestsFor,
  acceptRequest,
  declineRequest,
  getPartnership,
  partnershipsFor,
  otherUserId,
  setGoal,
  confirmGoal,
  periodKey,
  checkinsFor,
  checkinForPeriod,
  addCheckin,
};
