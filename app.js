import { runtime } from './runtime.js';
import { sample } from './sample.js';
import { readInvoice, eligible, approvedStatus } from './invoice.js';

const $ = id => document.getElementById(id);
const guest = new URLSearchParams(location.search).has('sign');
const local = runtime === 'counter';
const preview = runtime === 'static';
const key = 'cupshift.preview.v1:' + location.pathname;
const stage = [null, 'Open', 'Received', 'Paid'];
const labels = ['Read sample invoice', 'Simulate a hold', 'Simulate settlement', 'Check for duplicates'];
const states = {
  Open:['Open · Waiting for payment','The invoice is readable. No coffee has been added.'],
  Received:['Received · Still on hold','The café has not been paid yet. Keep this cup off the board.'],
  Paid:['Paid · Counted once','One ticket covers one cup. Checking it again cannot add another.'],
  Expired:['Expired','No cup added. Ask for a fresh invoice.'],
  Cancelled:['Cancelled','No cup added. Check the café invoice.']
};
let state = {cups:[], status:null};
let busy = false;
let checkTimer;
let watchUntil = 0;
let lastInvoice = local ? null : readInvoice(sample);
const cupCount = cups => cups.filter(c => !c.served).length;
const time = ms => new Date(ms).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit'});

$('mode').textContent = local ? 'Local · Testnet' : 'Demo · Testnet';
$('open-sign').hidden = guest;
$('counter').hidden = guest;
$('sign').hidden = !guest;
$('input-area').hidden = !local;
$('reset').hidden = local;
$('scope').textContent = local ? 'Local node · Read-only invoice checks · Testnet only' :
  preview ? 'Browser replay · No node connection or real payments' : 'Fiber SDK · Local mock node · No real payments';
$('source').textContent = local ? 'Read-only node check' : 'Simulated payments';

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}
function notice(text, error = false) {
  $('message').textContent = text;
  $('message').classList.toggle('error', error);
}
function popup(title, lines, confirm = 'Got it', action = null) {
  $('dialog-title').textContent = title;
  $('dialog-content').replaceChildren(...lines.map(x => typeof x === 'string' ? element('p',x) : x));
  $('cancel').hidden = !action;
  $('confirm').textContent = confirm;
  $('popup').returnValue = '';
  $('popup').onclose = () => {
    if ($('popup').returnValue === 'confirm' && action) action();
  };
  $('popup').showModal();
  (action ? $('cancel') : $('confirm')).focus();
}

function readPreview() {
  const empty = {cups:[],status:null};
  let value;
  try { value = JSON.parse(localStorage.getItem(key)); }
  catch { return empty; }
  if (!stage.includes(value?.status) || !Array.isArray(value.cups) ||
      value.cups.length !== Number(value.status === 'Paid')) return empty;
  const cup = value.cups[0];
  const timestamp = n => Number.isSafeInteger(n) && n > 0 && n < 8_640_000_000_000_000;
  if (value.status === 'Paid' && (!cup || cup.ref !== lastInvoice.paymentHash.slice(2,10) ||
      !timestamp(cup.funded) || cup.id !== cup.funded ||
      (cup.served !== null && !timestamp(cup.served)))) return empty;
  return {cups:value.cups,status:value.status};
}

async function api(name, data) {
  if (preview) {
    const replay = () => {
      const view = readPreview();
      if (name === 'sign') return {waiting:cupCount(view.cups)};
      if (name === 'view') return view;
      if (name === 'reset') {
        localStorage.removeItem(key);
        return {cups:[],status:null};
      }
      let added = false;
      if (name === 'verify') {
        const decoded = readInvoice(sample);
        if (view.status === data.previous) view.status = stage[Math.min(stage.indexOf(view.status) + 1,3)];
        if (approvedStatus(view.status) && !view.cups.length) {
          const now = Date.now();
          view.cups.push({id:now,ref:decoded.paymentHash.slice(2,10),funded:now,served:null});
          added = true;
        }
      } else if (name === 'serve') {
        const cup = view.cups.find(c => c.id === data.id && !c.served);
        if (!cup) throw new Error('This cup has already been served.');
        cup.served = Date.now();
      }
      localStorage.setItem(key, JSON.stringify(view));
      return {...view, added};
    };
    return navigator.locks ? navigator.locks.request(key, replay) : replay();
  }
  const result = await fetch('./api/' + name, data ? {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)
  } : {});
  const json = await result.json();
  if (!result.ok) throw new Error(json.error);
  return json;
}

function render() {
  const waiting = cupCount(state.cups);
  if ($('count').textContent !== String(waiting)) {
    $('count').classList.remove('bump');
    requestAnimationFrame(() => $('count').classList.add('bump'));
  }
  $('count').textContent = waiting;
  $('count').style.fontSize = waiting > 99 ? '60px' : '';
  $('noun').textContent = waiting === 1 ? 'cup waiting' : 'cups waiting';
  document.querySelector('.board').classList.toggle('funded', waiting > 0);
  $('serve').disabled = busy || !waiting;
  $('reset').disabled = busy;
  $('address').disabled = busy;
  $('verify').disabled = busy;
  $('download').disabled = !state.cups.length;
  const step = Math.max(0,stage.indexOf(state.status));
  const [title, body] = states[state.status] ?? (local ?
    ['Check a sponsored coffee','Paste a dedicated 1 tCKB testnet invoice from this café.'] :
    ['Try a sponsored coffee','Read a public Fiber invoice, then simulate a hold and settlement.']);
  $('state').textContent = title;
  $('explain').textContent = body;
  if (local && ['Open','Received'].includes(state.status) && Date.now() < watchUntil) {
    $('explain').textContent += ' Checking every 5 seconds.';
  }
  $('verify').textContent = busy ? 'Checking…' : local ? 'Check café node' : labels[step];
  document.querySelectorAll('.track i').forEach((n,i) => n.classList.toggle('on', i < step));
  document.querySelector('.state').classList.toggle('checked', step === 3);
  $('tally').textContent = state.cups.length + ' sponsored / ' + (state.cups.length - waiting) + ' served';
  $('empty').hidden = state.cups.length !== 0;
  $('history').replaceChildren(...state.cups.slice().reverse().map(cup => {
    const row = document.createElement('li');
    row.append(element('b','#' + cup.ref),element('span','Sponsored ' + time(cup.funded)));
    if (cup.served) row.append(element('span','Handed over ' + time(cup.served)));
    row.append(element('span',cup.served ? 'Served' : 'Waiting',cup.served ? 'stamp done' : 'stamp'));
    return row;
  }));
}

async function refresh() {
  if (busy) return;
  try {
    if (guest) {
      const {waiting} = await api('sign');
      $('sign-count').textContent = waiting ? waiting + (waiting === 1 ? ' cup is yours.' : ' cups to share.') : 'No cups waiting yet.';
      $('sign-note').textContent = waiting ? 'Ask for a house coffee. No questions asked.' : 'Check back soon, or sponsor the next coffee.';
    } else {
      const view = await api('view');
      if (busy) return;
      if (local) view.status = state.status;
      if (JSON.stringify(state.cups) !== JSON.stringify(view.cups) || view.status !== state.status) {
        state = view;
        render();
      }
    }
  } catch {
    if (guest) {
      $('sign-count').textContent = 'Please ask at the counter.';
      $('sign-note').textContent = 'The board is offline.';
    } else notice('Counter offline. Check the local server or browser storage.',true);
  }
}

async function act(name, data, auto = false) {
  if (busy) return;
  busy = true;
  render();
  notice('');
  try {
    if (name === 'verify') {
      clearTimeout(checkTimer);
      if (!auto) watchUntil = Date.now() + 120000;
      lastInvoice = readInvoice(local ? data.address : sample);
      if (local) eligible(lastInvoice,Date.now());
    }
    const previousStatus = state.status;
    state = await api(name, data);
    if (local && name === 'verify' && ['Open','Received'].includes(state.status) && Date.now() < watchUntil) {
      checkTimer = setTimeout(() => {
        if (data.address === $('address').value.trim()) act('verify',data,true);
      },5000);
    }
    if (local && name === 'serve') state.status = previousStatus;
    if (name === 'verify' && state.status === 'Paid') {
      notice(state.added ? 'One cup added. It’s ready for a guest.' : 'Already counted. The balance hasn’t changed.');
    } else if (name === 'serve') notice('Coffee handed over. The guest sign has been updated.');
    else if (name === 'reset') notice('Demo restarted.');
  } catch (error) {
    if (local && name === 'verify') state.status = null;
    notice(error.message || 'Could not update the counter.',true);
  } finally {
    busy = false;
    render();
  }
}

$('address').addEventListener('input', () => {
  clearTimeout(checkTimer);
  lastInvoice = null;
  state.status = null;
  notice('');
  render();
});
$('verify').onclick = () => act('verify',{previous:state.status,address:local ? $('address').value.trim() : undefined});
$('serve').onclick = () => {
  const cup = state.cups.find(c => !c.served);
  if (!cup) return;
  popup('Hand over one cup?', ['Mark ticket #' + cup.ref + ' as served when you give the coffee to your guest.'],
    'Mark served', () => act('serve',{id:cup.id}));
};
$('reset').onclick = () => popup('Restart the demo?', ['Clear this sample ticket and replay its three states.'],
  'Restart',() => act('reset',{}));
$('proof').onclick = () => {
  if (!lastInvoice) return popup('Invoice details',['Paste an invoice and check it first.']);
  const decoded = lastInvoice;
  const lines = [
    local ? 'Local testnet invoice. Only a matching Paid response on the café node counts.' :
      'Historical testnet invoice from the Fiber public-node guide. It has expired. All payment states here are simulated.',
    'Bech32m checksum passed · 100,000,000 shannons',
    'Payment hash',element('code',decoded.paymentHash),
    'Issued ' + new Date(decoded.created).toISOString(),
    'Expires ' + (decoded.expires ? new Date(decoded.expires).toISOString() : 'unspecified'),
    'The offline reader checks the format and fields. It does not verify the signature.'
  ];
  if (!preview) lines.push(element('code','@ckb-ccc/fiber → parse_invoice → get_invoice' + (local ? '' : ' · mock RPC')));
  popup('Invoice details',lines);
};
$('about').onclick = () => popup('How it works',[
  'A sponsor covers the next house coffee. The café checks its own Fiber invoice and puts one cup on the board only after settlement.',
  'Open Guest sign on a second screen. A visitor asks for a coffee and the barista marks one ticket served. No guest account, name or phone is collected.',
  local ? 'Use one café computer. Only signed 1 tCKB invoices marked “Cupshift coffee” and issued in the last 24 hours qualify.' :
    'The demo replays an expired public invoice. It never sends a payment. Restart the demo to try again.'
]);
$('download').onclick = () => {
  const rows = state.cups.map(c => [runtime,c.ref,new Date(c.funded).toISOString(),c.served ? new Date(c.served).toISOString() : ''].join(','));
  const csv = ['mode,invoice_ref,credited_utc,served_utc', ...rows].join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
  link.download = 'cupshift-' + runtime + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),1000);
};

if (!guest) render();
await refresh();
if (preview) addEventListener('storage',refresh);
else setInterval(refresh,1500);
