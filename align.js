/* The timings of a long recitation, from the model's timing head.
   This is step 10 of Quran Lab's documented engine (https://sdk.quranlab.ai/skills/quranlab-sdk/ref/engine.md, "The spans"),
   the same rules as public/engine.js, run over a whole surah: the states are a blank, the units of the first word, a blank,
   the units of the next word, and so on, ending with a blank; at each 20 ms frame the path stays, moves to the next state, or
   jumps over a blank to the unit after it; on a tie staying comes before moving and moving before jumping.
   Nothing here judges the recitation: it only says where each expected unit was held.

   Going back (o.back > 0, an addition to step 10): reciters stop and start again a few words back. From a blank between
   words the path may also go back to the blank before any of the o.back words behind it, and read those words again. It is
   taken only where it fits better than moving forward. Automatic mode also considers whole verses and optional openings. With o.back = 0 this is step 10 exactly, which
   tests/tazmin.test.js checks on every published engine vector.

   A surah is too long for one pass, so the audio comes in takes (each at most 20 minutes, cut where the audio is quietest),
   and each take is aligned from the state the take before ended in. Inside a take only a window of `width` states around
   the best one is kept (a beam). A take that is not the last ends in the best blank between words; the last ends as step 10
   says when its last states are reached. */
(function (root) {
  "use strict";
  const NEG = -Infinity, BLANK = 0;

  /* states(P, pw): P the units (word bars dropped), pw the word of each. st[s] is -1 for a blank or the index of a unit in P. */
  function states(P, pw) {
    const st = [-1], unitState = new Int32Array(P.length);
    for (let i = 0; i < P.length; i++) { if (i && pw[i] !== pw[i - 1]) st.push(-1); unitState[i] = st.length; st.push(i); }
    st.push(-1);
    return { st: Int32Array.from(st), unitState };
  }

  /* take(head, P, st, o): one take. head { frames, classes, values } is timing_log_probs; o.start the state the take starts
     in (0 for the first); o.last whether this is the last take; o.width the beam; o.back how many words back the path may go;
     o.fixed (optional) a flag per state: a blank flagged is never gone back to (the word after it is never read again);
     o.backAt (optional) a flag per frame of the take: a going back is taken only at a frame flagged (where the reader stopped).
     o.entries (optional, the first take only) more states the path may begin in, each a blank before a word: the words before
     it may be left unread (the isti'adha, which not every recording has). Each is scored as the start is, with nothing added.
     Returns { end (the state it ended in), score, visits: [[state, firstFrame, lastFrame + 1], ...] in time order }. A state can
     have more than one visit when the reading went back over it. */
  function take(head, P, st, o) {
    const T = head.frames, C = head.classes, V = head.values, NS = st.length, K = o.back || 0;
    if (!T) return { end: o.start, visits: [] };
    // Precompute emitted token id per state (avoids closure + branch inside the inner DP loop).
    const tokenOf = new Int32Array(NS);
    for (let s = 0; s < NS; s++) tokenOf[s] = st[s] < 0 ? BLANK : P[st[s]];
    // Precompute blank state indices when going-back is enabled so we only visit actual blanks.
    let B = null, blankIdx = null;
    if (K) {
      const bl = [];
      blankIdx = new Int32Array(NS).fill(-1);
      for (let s = 0; s < NS; s++) if (st[s] < 0) { blankIdx[s] = bl.length; bl.push(s); }
      B = Int32Array.from(bl);
    }
    // Encoding a partial return needs a frame and a word offset. A complete
    // verse has a unique destination and competes directly on acoustic evidence.
    const partialCost = o.rules ? Math.log(Math.max(1, T * K)) : 0;
    const rules = o.rules, fixed = o.fixed || null, backAt = o.backAt || null, quietAt = o.quietAt || null;
    // a later take keeps a quarter of the window behind the blank it goes on from, as every frame after keeps behind the best
    // state, so the reading may go back from there. Nothing is in those states at the first frame.
    const behind = o.start > 0 ? Math.min(o.start, (o.width || 2000) >> 2) : 0, W = Math.min(o.width || 2000, NS - o.start + behind);
    // A blank reached by a return cannot start another return until a unit
    // has been consumed. Otherwise two jumps can bypass the opening rules.
    const returning = o.rules ? new Uint8Array(W) : null;
    let lo = o.start - behind, dp = new Float64Array(W).fill(NEG), nx = new Float64Array(W);
    const los = new Int32Array(T), back = new Int16Array(T * W), z = o.start - lo;
    dp[z] = V[tokenOf[o.start]];
    if (z + 1 < W) dp[z + 1] = V[tokenOf[o.start + 1]];   // the first take may start in its first blank or its first unit (step 10)
    if (o.start > 0 && st[o.start] < 0 && z + 1 < W) dp[z + 1] = NEG;   // a later take goes on from the blank the take before ended in
    if (o.start === 0 && o.entries) for (const e of o.entries) {   // or from a blank further on, the words before it not read
      if (e - lo < W) { const ev = V[tokenOf[e]]; if (ev > dp[e - lo]) dp[e - lo] = ev; }
      if (e + 1 - lo < W && st[e + 1] >= 0) { const ev = V[tokenOf[e + 1]]; if (ev > dp[e + 1 - lo]) dp[e + 1 - lo] = ev; }
    }
    los[0] = lo;
    // Compete with an untranscribed tail only after the last reference unit.
    // A free token costs log(C) when it changes, so a matching repeat wins.
    let tail = NEG, tailAt = -1, tailToken = BLANK;
    const bLen = B ? B.length - 1 : 0;
    for (let t = 1; t < T; t++) {
      // slide the window: keep a quarter of it behind the best state, never moving back
      let best = 0, bestVal = dp[0];
      for (let k = 1; k < W; k++) { const dv = dp[k]; if (dv >= bestVal) { bestVal = dv; best = k; } }
      const rawShift = Math.max(0, Math.min(best - (W >> 2), NS - W - lo));
      // Prevent sudden noisy spikes from teleporting the beam past repeated segments when rules are active.
      const shift = rules ? Math.min(rawShift, 6) : rawShift;
      if (shift && returning) { returning.copyWithin(0, shift); returning.fill(0, W - shift); }
      if (shift) { dp.copyWithin(0, shift); dp.fill(NEG, W - shift); lo += shift; }
      los[t] = lo;
      const rowOff = t * C, btOff = t * W, maxState = lo + W - 1;
      if (rules && o.last && maxState === NS - 1) {
        let top = BLANK;
        for (let j = 1; j < C; j++) if (V[rowOff + j] > V[rowOff + top]) top = j;
        const free = V[rowOff + top] - (top === BLANK || top === tailToken ? 0 : Math.log(C));
        if (dp[W - 1] >= tail) { tail = dp[W - 1]; tailAt = t; }
        tail += free;
        tailToken = top;
      }
      const allowBack = !!(K && (!backAt || backAt[t]));
      for (let k = 0; k < W; k++) {
        const s = lo + k; let v = dp[k], b = 0;   // staying comes before moving, moving before jumping, jumping before going back
        if (k > 0) { const pv = dp[k - 1]; if (pv > v) { v = pv; b = 1; } }
        if (k > 1 && st[s] >= 0 && st[s - 1] < 0) { const jv = dp[k - 2]; if (jv > v) { v = jv; b = 2; } }
        if (rules && s === rules.first && rules.afterIst < s && rules.afterIst >= lo) {
          const skip = dp[rules.afterIst - lo];
          if (skip > v) { v = skip; b = s - rules.afterIst; }
        }
        if (allowBack && st[s] < 0 && !(fixed && fixed[s])) {
          const bj = blankIdx[s], bEnd = bj + K < bLen ? bj + K : bLen;
          const whole = rules && rules.whole[bj];
          if (whole && B[whole] <= maxState && !returning[B[whole] - lo]) {
            const wholeCost = quietAt && !quietAt[t] && !rules.teaching ? partialCost * 0.5 : 0;
            const wv = dp[B[whole] - lo] - wholeCost;
            if (wv > v) { v = wv; b = s - B[whole]; }
          }
          if (!rules || !rules.opening[bj]) for (let m = bj + 1; m <= bEnd; m++) {
            const a = B[m];
            if (a > maxState) break;
            if (returning && returning[a - lo]) continue;
            // Crossing a verse boundary also changes the end of the previous turn.
            let baseCost = partialCost;
            if (rules) {
              if (rules.teaching) baseCost = (!quietAt || quietAt[t]) ? partialCost * 0.25 : partialCost * 1.5;
              else if (quietAt) baseCost = quietAt[t] ? partialCost * 0.5 : partialCost * 1.5;
            }
            const cost = rules && m > rules.verseEnd[bj] ? 2 * baseCost : baseCost;
            const dv = dp[a - lo] - cost;
            if (dv > v) { v = dv; b = s - a; }
          }
        }
        if (returning && b) returning[k] = b < 0 ? 1 : 0;
        nx[k] = v === NEG ? NEG : v + V[rowOff + tokenOf[s]];
        back[btOff + k] = b;
      }
      const x = dp; dp = nx; nx = x;
    }
    // where it ends
    let k = -1;
    if (o.last && los[T - 1] + W >= NS) {   // the surah's own end is in the window: as step 10, of the two ends the last blank wins a tie
      const a = NS - 1 - los[T - 1], b = a - 1;
      k = b >= 0 && dp[b] > dp[a] ? b : a;
    }
    if (k < 0 || dp[k] === NEG) {   // else the best blank between words, the furthest on of equals (never a going back at the cut)
      k = -1; for (let j = 0; j < W; j++) if (st[los[T - 1] + j] < 0 && dp[j] > NEG && (k < 0 || dp[j] >= dp[k])) k = j;
    }
    const trimmed = tailAt > 0 && tail > dp[k] + Math.log(T);
    const end = trimmed ? NS - 1 : los[T - 1] + k, visits = [];
    let s = end, lastT = (trimmed ? tailAt : T) - 1;
    for (let t = lastT; t >= 0; t--) {
      const b = back[t * W + (s - los[t])];
      if (t === 0 || b) { visits.push([s, t, lastT + 1]); lastT = t - 1; }
      s -= b;
    }
    visits.reverse();
    return { end, visits, score: trimmed ? tail : dp[k], tailAt: trimmed ? tailAt : null };   // score: the path's summed log probability (used to compare readings of one stretch)
  }

  /* spoken(visits, st, pw): the words as they were read, in time order. Each { word, start, end (frames), back } where back
     is true when the reading went back to begin this word; and the pauses: [[startFrame, endFrame], ...]. */
  function spoken(visits, st, pw) {
    const out = [], pauses = []; let cur = null, prevState = -1, wentBack = false;
    for (const [s, a, b] of visits) {
      if (s < prevState) wentBack = true;
      prevState = s;
      if (st[s] < 0) { cur = null; if (b > a) pauses.push([a, b]); continue; }
      const w = pw[st[s]];
      if (cur && cur.word === w && !wentBack) { cur.end = b; continue; }
      cur = { word: w, start: a, end: b, back: wentBack }; out.push(cur); wentBack = false;
    }
    return { words: out, pauses };
  }

  // Boundaries in blank-state order. Opening phrases may repeat independently.
  function autoRules({words, pw}, unitState, surah, opts) {
    const order = pw.filter((id, i) => !i || pw[i - 1] !== id).map(id => words[id]);
    const blank = n => unitState[pw.findIndex(id => words[id].ayah >= n)] - 1;
    const afterIst = blank(0), first = blank(surah === 1 && order.some(w => w.ayah === 2) ? 2 : 1);
    const whole = new Int32Array(order.length), verseEnd = new Int32Array(order.length), opening = new Uint8Array(order.length);
    for (let i = 0; i < order.length;) {
      let end = i + 1;
      while (end < order.length && order[end].ayah === order[i].ayah) end++;
      whole[i] = end;
      verseEnd.fill(end, i, end);
      if (order[i].ayah <= 0) opening.fill(1, i, end);
      i = end;
    }
    return { whole, verseEnd, opening, afterIst, first, entries: [...new Set([afterIst, first])], teaching: Boolean(opts && opts.teaching) };
  }

  const api = { states, take, spoken, autoRules };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Tazmin = api;
})(typeof self !== "undefined" ? self : this);
