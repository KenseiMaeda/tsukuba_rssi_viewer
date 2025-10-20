import { initializeApp } from "https://www.gstatic.com/firebasejs/11.9.1/firebase-app.js";
import {
  getDatabase, ref, onChildAdded, query, limitToLast, get, child, orderByKey
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-database.js";

import { firebaseConfig } from './config.js';
import { parseTime } from './utils.js';
import { upsertFromLatLng, upsertFromName } from './buses.js';

export const appFb = initializeApp(firebaseConfig);
export const db  = getDatabase(appFb);

export async function backfillReceiver(map, ui, receiverId, n=20){
  try{
    const q = query(ref(db, `beacon_logs/${receiverId}`), orderByKey(), limitToLast(n));
    const snap = await get(q);
    if (!snap.exists()) return;
    const vals = snap.val();
    const keys = Object.keys(vals).sort();
    for (const k of keys){
      const v = vals[k]; if (!v) continue;
      const t = parseTime(v.time);
      if (typeof v.lat === 'number' && typeof v.lng === 'number') {
        upsertFromLatLng(map, ui, receiverId, v.name ?? '', v.lat, v.lng, t, v.rssi);
      } else {
        upsertFromName(map, ui, receiverId, v.name, t, v.rssi);
      }
    }
  }catch(e){ console.warn('[BACKFILL] failed', receiverId, e); }
}

export function subscribeReceiverLive(map, ui, receiverId, onErr){
  const q1 = query(ref(db, `beacon_logs/${receiverId}`), limitToLast(1));
  onChildAdded(q1, (logSnap) => {
    const v = logSnap.val(); if(!v) return;
    const t = parseTime(v.time);
    if (typeof v.lat === 'number' && typeof v.lng === 'number') {
      upsertFromLatLng(map, ui, receiverId, v.name ?? '', v.lat, v.lng, t, v.rssi);
    } else {
      upsertFromName(map, ui, receiverId, v.name, t, v.rssi);
    }
    ui.lastUpdatedEl && (ui.lastUpdatedEl.textContent =
      `— 更新: ${new Date().toLocaleTimeString()} | BUILD: ${new Date().toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})}`);
  }, (err) => { onErr?.(err); });
}

export async function initReceivers(map, ui, setErr){
  try{
    const root = ref(db);
    const recvSnap = await get(child(root, "beacon_logs"));
    if (recvSnap.exists()) {
      const receivers = Object.keys(recvSnap.val());
      console.log("[DEBUG] receivers:", receivers);
      for (const rid of receivers){
        await backfillReceiver(map, ui, rid, 20);
        subscribeReceiverLive(map, ui, rid, (e)=> setErr?.(e?.message ?? String(e)));
      }
    } else {
      console.warn("[DEBUG] beacon_logs が空 or 読み取り不可");
    }
  }catch(e){ console.error("[DEBUG] initial get error:", e); setErr?.(e?.message ?? String(e)); }
}
