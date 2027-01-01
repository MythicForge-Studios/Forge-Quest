// Quest Forge — server.js
// PROVISIONAL: in-memory state. Add persistence (JSON file / DB) for real campaigns.
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ---- Room state -------------------------------------------------------
const rooms = {};

function makeRoom() {
  return {
    hostId: null,
    phase: 'lobby',          // lobby -> guild -> table
    players: {},
    campaign: null,
    quest: null,
    turnOrder: [],
    log: []
  };
}

// ---- Reference data (PROVISIONAL values) ------------------------------
const RACES = {
  Human:   { hp: 14, attrs: { str: 3, agi: 3, end: 3, int: 3, per: 3 }, will: 'moderate' },
  Elf:     { hp: 12, attrs: { str: 2, agi: 4, end: 2, int: 4, per: 4 }, will: 'strong' },
  Dwarf:   { hp: 16, attrs: { str: 4, agi: 2, end: 4, int: 2, per: 3 }, will: 'unknown' },
  Orc:     { hp: 17, attrs: { str: 5, agi: 2, end: 4, int: 1, per: 2 }, will: 'very weak' },
  Halfling:{ hp: 11, attrs: { str: 1, agi: 5, end: 2, int: 3, per: 4 }, will: 'unknown' }
};

const BACKGROUNDS = {
  Human:   ['Farmer','Soldier','Merchant','Scholar','Thief','Sailor'],
  Elf:     ['Ranger','Scribe','Herbalist','Scout','Minstrel'],
  Dwarf:   ['Blacksmith','Miner','Brewer','Stonecutter','Shieldbearer'],
  Orc:     ['Raider','Hunter','Smith','Guard','Beastmaster'],
  Halfling:['Burglar','Cook','Messenger','Tinkerer','Poacher']
};

const CHALLENGE_POOL = [
  { id:'c1', label:'MANDATORY', title:'Goblin Ambush', text:'Defeat the goblin raiders.', check:'Combat / Strength', difficulty:1 },
  { id:'c2', label:'OPTIONAL',  title:'Hidden Cavern',  text:'Explore the hidden cavern for rewards.', check:'Perception', difficulty:1 },
  { id:'c3', label:'MANDATORY', title:'The Fallen Bridge', text:'Investigate the collapsed bridge.', check:'Agility', difficulty:2 },
  { id:'c4', label:'MANDATORY', title:'Bandit Toll',   text:'Persuade or fight the bandits.', check:'Persuasion / Combat', difficulty:2 },
  { id:'c5', label:'OPTIONAL',  title:'Wandering Merchant', text:'Trade with a traveller.', check:'Trading', difficulty:1 },
  { id:'c6', label:'MANDATORY', title:'The Spire of Shadows', text:'Ascend and disable the spire.', check:'Will / Intelligence', difficulty:3 },
  { id:'c7', label:'OPTIONAL',  title:'Lost Shrine',   text:'Make an offering at the shrine.', check:'Will', difficulty:2 },
  { id:'c8', label:'MANDATORY', title:'The Bandit Lord', text:'Defeat the Bandit Lord.', check:'Combat', difficulty:3 },
  { id:'c9', label:'OPTIONAL',  title:'Trapped Chest', text:'Disarm the trap and open the chest.', check:'Lockpicking', difficulty:2 },
  { id:'c10',label:'MANDATORY', title:'Frozen Pass',   text:'Survive the cold crossing.', check:'Endurance', difficulty:2 }
];

const QUEST_POOL = [
  { id:'q1', category:'Rescue',    title:'The Lost Shepherd', situation:'A shepherd has vanished in the hills.', objective:'Find and return the shepherd.', reward:'15 gold, +1 renown', failure:'-2 renown' },
  { id:'q2', category:'Exploration', title:'The Fallen Bridge', situation:'A bridge has collapsed, blocking the road.', objective:'Investigate the collapse.', reward:'20 gold', failure:'-1 renown' },
  { id:'q3', category:'Escort',    title:'Goat to the Fair', situation:'A farmer fears bandits on the road.', objective:'Escort farmer and goat safely.', reward:'10 goat-meat portions', failure:'-2 renown' },
  { id:'q4', category:'Rescue',    title:'The Bandit Stronghold', situation:'Villagers are held by bandits.', objective:'Free the villagers.', reward:'30 gold, +2 renown', failure:'-3 renown' }
];

const BOSSES = [
  { id:'b1', title:'The Dragon', text:'Defeat the Dragon to save the realm.' },
  { id:'b2', title:'The Lich King', text:'Destroy the Lich King and his phylactery.' }
];

// Skill tier helper (rulebook §4: Beginner +0, Trained +1, Skilled +2, Expert +3)
// PROVISIONAL mapping from skill XP to tier.
function skillTier(xp) {
  if (xp >= 300) return { name:'Expert',   bonus:3 };
  if (xp >= 150) return { name:'Skilled',  bonus:2 };
  if (xp >= 50)  return { name:'Trained',  bonus:1 };
  return { name:'Beginner', bonus:0 };
}

// ---- Helpers ----------------------------------------------------------
function randFrom(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function shuffle(a) { a = a.slice(); for (let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];} return a; }

function publicRoom(r) {
  return {
    phase: r.phase,
    hostId: r.hostId,
    players: Object.values(r.players).map(p => ({
      id: p.id, name: p.name, race: p.race, background: p.background,
      hp: p.hp, maxHp: p.maxHp, attrs: p.attrs,
      skills: p.skills,
      satchel: p.satchel,
      satchelSlots: p.satchelSlots,
      gold: p.gold, renown: p.renown,
      level: p.level, xp: p.xp,
      pendingAttributePoints: p.pendingAttributePoints,
      raceLocked: p.raceLocked
    })),
    campaign: r.campaign,
    quest: r.quest,
    turnOrder: r.turnOrder
  };
}

// ---- Socket handlers --------------------------------------------------
io.on('connection', (socket) => {
  socket.on('joinRoom', ({ roomId, name }) => {
    if (!rooms[roomId]) rooms[roomId] = makeRoom();
    const room = rooms[roomId];
    if (!room.hostId) room.hostId = socket.id;

    const player = {
      id: socket.id, name: name || `Player-${socket.id.slice(0,4)}`,
      race: null, background: null, raceLocked: false,
      hp: 0, maxHp: 0, attrs: {},
      skills: {},
      satchel: [],
      satchelSlots: 6,            // PROVISIONAL base capacity
      gold: 0, renown: 0,
      level: 1, xp: 0,
      pendingAttributePoints: 0
    };
    room.players[socket.id] = player;
    socket.join(roomId);
    socket.data.roomId = roomId;
    io.to(roomId).emit('state', publicRoom(room));
    io.to(roomId).emit('system', `${player.name} joined the party.`);
  });

  socket.on('chooseRace', ({ race }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p || p.raceLocked) return;
    if (!RACES[race]) return;
    const bg = randFrom(BACKGROUNDS[race]);
    const r = RACES[race];
    p.race = race;
    p.background = bg;
    p.raceLocked = true;
    p.maxHp = r.hp; p.hp = r.hp;
    p.attrs = { ...r.attrs };
    p.skills = { Combat: 0, Stealth: 0, Perception: 0, Will: 0 };
    io.to(socket.data.roomId).emit('state', publicRoom(room));
    io.to(socket.data.roomId).emit('system', `${p.name} chose ${race} — background drawn: ${bg}.`);
  });

  // ---- Character sheet edits (owner only) ----------------------------
  socket.on('sheet:updateName', ({ name }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p || !name?.trim()) return;
    p.name = name.trim().slice(0, 32);
    io.to(socket.data.roomId).emit('state', publicRoom(room));
  });

  socket.on('sheet:heal', ({ amount }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p) return;
    const amt = Math.max(0, Math.min(999, parseInt(amount, 10) || 0));
    p.hp = Math.min(p.maxHp, p.hp + amt);
    io.to(socket.data.roomId).emit('state', publicRoom(room));
    io.to(socket.data.roomId).emit('system', `${p.name} healed ${amt} → ${p.hp}/${p.maxHp} HP.`);
  });

  socket.on('sheet:damage', ({ amount }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p) return;
    const amt = Math.max(0, Math.min(999, parseInt(amount, 10) || 0));
    p.hp = Math.max(0, p.hp - amt);
    io.to(socket.data.roomId).emit('state', publicRoom(room));
    io.to(socket.data.roomId).emit('system', `${p.name} took ${amt} damage → ${p.hp}/${p.maxHp} HP.`);
  });

  socket.on('sheet:addSkill', ({ name }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p || !name?.trim()) return;
    const key = name.trim().slice(0, 24);
    if (p.skills[key] !== undefined) return;
    p.skills[key] = 0;
    io.to(socket.data.roomId).emit('state', publicRoom(room));
  });

  socket.on('sheet:removeSkill', ({ name }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p) return;
    if ((p.skills[name] ?? 0) > 0) return;
    delete p.skills[name];
    io.to(socket.data.roomId).emit('state', publicRoom(room));
  });

  socket.on('sheet:addItem', ({ name, qty, note }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p || !name?.trim()) return;
    if (p.satchel.length >= p.satchelSlots) {
      socket.emit('system', `Satchel full (${p.satchelSlots}/${p.satchelSlots}). Upgrade or remove items.`);
      return;
    }
    p.satchel.push({ name: name.trim().slice(0, 32), qty: Math.max(1, parseInt(qty, 10) || 1), note: (note || '').slice(0, 40) });
    io.to(socket.data.roomId).emit('state', publicRoom(room));
  });

  socket.on('sheet:removeItem', ({ index }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p) return;
    if (index >= 0 && index < p.satchel.length) {
      p.satchel.splice(index, 1);
      io.to(socket.data.roomId).emit('state', publicRoom(room));
    }
  });

  socket.on('sheet:upgradeSatchel', () => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p) return;
    if (p.gold < 25) { socket.emit('system', 'Need 25 gold to upgrade satchel (PROVISIONAL cost).'); return; }
    if (p.satchelSlots >= 10) { socket.emit('system', 'Satchel at maximum capacity (PROVISIONAL cap 10).'); return; }
    p.gold -= 25;
    p.satchelSlots += 1;
    io.to(socket.data.roomId).emit('state', publicRoom(room));
    io.to(socket.data.roomId).emit('system', `${p.name} upgraded satchel to ${p.satchelSlots} slots.`);
  });

  // Spend attribute point on level-up (PROVISIONAL — rulebook says undecided)
  socket.on('sheet:spendAttr', ({ attr }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p) return;
    if (p.pendingAttributePoints <= 0) return;
    if (!['str','agi','end','int','per'].includes(attr)) return;
    p.attrs[attr] = (p.attrs[attr] || 0) + 1;
    p.pendingAttributePoints--;
    io.to(socket.data.roomId).emit('state', publicRoom(room));
    io.to(socket.data.roomId).emit('system', `${p.name} raised ${attr.toUpperCase()} to ${p.attrs[attr]}.`);
  });

  socket.on('sheet:addSkillXp', ({ skill, amount }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p) return;
    if (p.skills[skill] === undefined) return;
    p.skills[skill] += Math.max(0, parseInt(amount, 10) || 0);
    io.to(socket.data.roomId).emit('state', publicRoom(room));
  });

  // ---- Lobby / guild / campaign --------------------------------------
  socket.on('enterGuild', () => {
    const room = rooms[socket.data.roomId]; if (!room || socket.id !== room.hostId) return;
    room.phase = 'guild';
    io.to(socket.data.roomId).emit('state', publicRoom(room));
  });

  socket.on('startCampaign', ({ type }) => {
    const room = rooms[socket.data.roomId]; if (!room || socket.id !== room.hostId) return;
    if (type === 'Save a Kingdom') {
      const boss = randFrom(BOSSES);
      room.campaign = { type, boss, quests: [], currentQuestIndex: -1, planned: false };
    } else {
      room.campaign = { type, boss: null, quests: [], currentQuestIndex: -1, planned: true };
    }
    room.phase = 'table';
    io.to(socket.data.roomId).emit('state', publicRoom(room));
    io.to(socket.data.roomId).emit('system', `Campaign started: ${type}${room.campaign.boss ? ' — Final Boss: ' + room.campaign.boss.title : ''}`);
  });

  socket.on('planCampaign', ({ quests }) => {
    const room = rooms[socket.data.roomId]; if (!room || socket.id !== room.hostId) return;
    if (!room.campaign || room.campaign.type !== 'Save a Kingdom') return;
    room.campaign.quests = quests.map(q => ({ category: q.category, challengeCount: q.challengeCount, drawn: null }));
    room.campaign.planned = true;
    io.to(socket.data.roomId).emit('state', publicRoom(room));
    io.to(socket.data.roomId).emit('system', `Campaign planned: ${quests.length} quests.`);
  });

  socket.on('drawQuest', ({ category, challengeCount }) => {
    const room = rooms[socket.data.roomId]; if (!room || socket.id !== room.hostId) return;
    const pool = QUEST_POOL.filter(q => q.category === category);
    const card = pool.length ? randFrom(pool) : { id:'qauto', category, title:'Unnamed Quest', situation:'…', objective:'…', reward:'—', failure:'—' };
    const n = Math.min(7, Math.max(3, challengeCount || 3));
    const challenges = shuffle(CHALLENGE_POOL).slice(0, n);
    room.quest = { card, challenges, revealed: 0, completed: 0, accepted: false, category, challengeCount: n };
    io.to(socket.data.roomId).emit('state', publicRoom(room));
    io.to(socket.data.roomId).emit('system', `Quest drawn: ${card.title} (${n} challenge cards dealt face-down).`);
  });

  socket.on('acceptQuest', ({ accept }) => {
    const room = rooms[socket.data.roomId]; if (!room || socket.id !== room.hostId || !room.quest) return;
    room.quest.accepted = accept;
    if (accept) io.to(socket.data.roomId).emit('system', `Quest accepted: ${room.quest.card.title}`);
    else { room.quest = null; io.to(socket.data.roomId).emit('system', 'Quest declined — no penalty.'); }
    io.to(socket.data.roomId).emit('state', publicRoom(room));
  });

  socket.on('revealChallenge', () => {
    const room = rooms[socket.data.roomId]; if (!room || !room.quest || socket.id !== room.hostId) return;
    if (room.quest.revealed >= room.quest.challenges.length) return;
    room.quest.revealed++;
    const ch = room.quest.challenges[room.quest.revealed - 1];
    io.to(socket.data.roomId).emit('state', publicRoom(room));
    io.to(socket.data.roomId).emit('system', `Challenge revealed: ${ch.title} [${ch.label}]`);
  });

  socket.on('resolveChallenge', ({ index, completed }) => {
    const room = rooms[socket.data.roomId]; if (!room || !room.quest) return;
    if (index !== room.quest.revealed - 1) return;
    const ch = room.quest.challenges[index];
    if (!completed && ch.label === 'MANDATORY') return;
    if (completed) room.quest.completed++;
    io.to(socket.data.roomId).emit('system', completed ? `Challenge completed: ${ch.title}` : `Challenge skipped: ${ch.title}`);
    io.to(socket.data.roomId).emit('state', publicRoom(room));
  });

  socket.on('finishQuest', () => {
    const room = rooms[socket.data.roomId]; if (!room || !room.quest || socket.id !== room.hostId) return;
    const ok = room.quest.completed >= 3;
    if (ok) {
      Object.values(room.players).forEach(p => {
        p.xp += 50;
        p.gold += 10;
        while (p.xp >= p.level * 100) {
          p.xp -= p.level * 100;
          p.level++;
          p.pendingAttributePoints++;
        }
      });
      io.to(socket.data.roomId).emit('system', `Quest SUCCESS: ${room.quest.card.title} — reward: ${room.quest.card.reward} (+50 Quest XP, +10 gold)`);
    } else {
      io.to(socket.data.roomId).emit('system', `Quest FAILED: ${room.quest.card.title} — fewer than 3 challenges completed. Consequence: ${room.quest.card.failure}`);
    }
    if (room.campaign) room.campaign.currentQuestIndex++;
    room.quest = null;
    io.to(socket.data.roomId).emit('state', publicRoom(room));
  });

  // ---- Chat / dice ----------------------------------------------------
  socket.on('chat', ({ text }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p) return;
    io.to(socket.data.roomId).emit('chat', { name: p.name, text, ts: Date.now() });
  });

  socket.on('roll', ({ dice, count, label }) => {
    const room = rooms[socket.data.roomId]; if (!room) return;
    const p = room.players[socket.id]; if (!p) return;
    if (![6, 12].includes(dice)) return;
    const n = Math.max(1, Math.min(10, count || 1));
    const rolls = Array.from({ length: n }, () => 1 + Math.floor(Math.random() * dice));
    const total = rolls.reduce((a, b) => a + b, 0);
    const doubles = n === 2 && rolls[0] === rolls[1] && dice === 12;
    io.to(socket.data.roomId).emit('roll', { name: p.name, dice, count: n, rolls, total, doubles, label: label || '', ts: Date.now() });
  });

  socket.on('disconnect', () => {
    const roomId = socket.data.roomId; if (!roomId || !rooms[roomId]) return;
    const room = rooms[roomId];
    const p = room.players[socket.id];
    delete room.players[socket.id];
    if (room.hostId === socket.id) room.hostId = Object.keys(room.players)[0] || null;
    io.to(roomId).emit('state', publicRoom(room));
    if (p) io.to(roomId).emit('system', `${p.name} left.`);
    if (Object.keys(room.players).length === 0) delete rooms[roomId];
  });
});

const PORT = process.env.PORT || 10000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Quest Forge running on port ${PORT}`);
});
