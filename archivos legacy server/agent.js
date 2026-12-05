#!/usr/bin/env node
/* Legacy Servers · agente local
   Arranca y detiene servidores reales en TU máquina (o VPS) y le dice a la web su estado real.
   Sin dependencias: solo Node 16+.   Uso:  node agent.js            */
const http = require('http'), net = require('net'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = +process.env.AGENT_PORT || 8787;
const HOST = process.env.AGENT_HOST || '127.0.0.1';   // 0.0.0.0 solo si sabés lo que hacés
const FILE = path.join(__dirname, 'servers.json');

let db = { token: crypto.randomBytes(16).toString('hex'), servers: [] };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) {}
const save = () => fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
save();

const run = {};  // id -> { child, status, log[], stopping }
const st = id => run[id] || (run[id] = { child: null, status: 'off', log: [], stopping: false });
function log(id, txt) {
  const r = st(id);
  txt.toString().split(/\r?\n/).filter(Boolean).forEach(l => r.log.push(l));
  if (r.log.length > 200) r.log.splice(0, r.log.length - 200);
}
const portOpen = port => new Promise(res => {
  const s = net.connect({ port, host: '127.0.0.1' });
  s.setTimeout(800);
  s.on('connect', () => { s.destroy(); res(true); });
  s.on('timeout', () => { s.destroy(); res(false); });
  s.on('error', () => res(false));
});

function start(sv) {
  const r = st(sv.id);
  if (r.child) return;
  const cmd = sv.cmd.replace(/\{port\}/g, sv.port);
  r.status = 'wait'; r.stopping = false; r.log = [];
  log(sv.id, `> ${cmd}`);
  const child = spawn(cmd, { cwd: sv.cwd || __dirname, shell: true, env: { ...process.env, PORT: String(sv.port) } });
  r.child = child;
  child.stdout.on('data', d => log(sv.id, d));
  child.stderr.on('data', d => log(sv.id, d));
  child.on('error', e => { log(sv.id, 'Error: ' + e.message); r.child = null; r.status = 'off'; });
  child.on('exit', code => { log(sv.id, `Proceso terminado (código ${code})`); r.child = null; r.status = 'off'; });
}
function stop(sv) {
  const r = st(sv.id);
  if (!r.child) return;
  r.stopping = true;
  try { r.child.stdin.write('stop\n'); } catch (e) {}
  const c = r.child;
  setTimeout(() => { if (r.child === c) c.kill('SIGTERM'); }, 5000);
  setTimeout(() => { if (r.child === c) c.kill('SIGKILL'); }, 12000);
}
// "Online" real = proceso vivo Y puerto aceptando conexiones
setInterval(async () => {
  for (const sv of db.servers) {
    const r = st(sv.id);
    if (!r.child) continue;
    r.status = r.stopping ? 'wait' : (await portOpen(sv.port) ? 'on' : 'wait');
  }
}, 1500);

const view = sv => ({ id: sv.id, n: sv.n, port: sv.port, cmd: sv.cmd, cwd: sv.cwd, s: st(sv.id).status, log: st(sv.id).log.slice(-40) });

http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Token');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'OPTIONS') return res.end();
  const send = (code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
  if (req.headers['x-token'] !== db.token) return send(401, { error: 'Token incorrecto' });
  let body = '';
  req.on('data', d => { body += d; if (body.length > 1e5) req.destroy(); });
  req.on('end', () => {
    let j = {}; try { j = body ? JSON.parse(body) : {}; } catch (e) {}
    const url = req.url.split('?')[0], m = url.match(/^\/servers(?:\/([\w-]+))?(?:\/(start|stop))?$/);
    if (!m) return send(404, { error: 'No existe' });
    const [, id, act] = m;
    if (!id) {
      if (req.method === 'GET') return send(200, db.servers.map(view));
      if (req.method === 'POST') {
        const n = String(j.n || '').trim().slice(0, 24), port = +j.port, cmd = String(j.cmd || '').trim();
        if (!n || !cmd) return send(400, { error: 'Falta el nombre o el comando' });
        if (!(port > 0 && port < 65536)) return send(400, { error: 'Puerto inválido' });
        if (db.servers.some(s => s.port === port)) return send(400, { error: 'Ese puerto ya está en uso por otro servidor' });
        const sv = { id: crypto.randomBytes(4).toString('hex'), n, port, cmd, cwd: String(j.cwd || '').trim() };
        db.servers.push(sv); save(); return send(200, view(sv));
      }
    }
    const sv = db.servers.find(s => s.id === id);
    if (!sv) return send(404, { error: 'Servidor no encontrado' });
    if (req.method === 'POST' && act === 'start') { start(sv); return send(200, view(sv)); }
    if (req.method === 'POST' && act === 'stop') { stop(sv); return send(200, view(sv)); }
    if (req.method === 'DELETE' && !act) {
      if (st(id).child) return send(400, { error: 'Detené el servidor antes de eliminarlo' });
      db.servers = db.servers.filter(s => s !== sv); delete run[id]; save(); return send(200, { ok: true });
    }
    send(405, { error: 'Método no permitido' });
  });
}).listen(PORT, HOST, () => {
  console.log(`\nLegacy Servers · agente activo en http://${HOST}:${PORT}`);
  console.log(`Token (pegalo en la web):  ${db.token}\n`);
});

process.on('SIGINT', () => { Object.values(run).forEach(r => r.child && r.child.kill()); process.exit(); });
