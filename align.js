/* The timings of a long recitation, from the model's timing head.
   This is step 10 of Quran Lab's documented engine (https://sdk.quranlab.ai/skills/quranlab-sdk/ref/engine.md, "The spans"),
   the same rules as public/engine.js, run over a whole surah: the states are a blank, the units of the first word, a blank,
   the units of the next word, and so on, ending with a blank; at each 20 ms frame the path stays, moves to the next state, or
   jumps over a blank to the unit after it; on a tie staying comes before moving and moving before jumping.
   Nothing here judges the recitation: it only says where each expected unit was held.

   Going back (o.back > 0, an addition to step 10): reciters stop and start again a few words back. From a blank between
   words the path may also go back to the blank before any of the o.back words behind it, and read those words again. It is
   taken only where it fits the timing head strictly better than every way forward, with nothing added to or taken from the
   score, so a reading that never goes back gives the same path as step 10. With o.back = 0 this is step 10 exactly, which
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
    const em = (t, s) => V[t * C + (st[s] < 0 ? BLANK : P[st[s]])];
    if (!T) return { end: o.start, visits: [] };
    // for each blank, the blank K words ahead: the furthest a path may come back from
    const reach = new Int32Array(NS).fill(-1);
    if (K) { const B = []; for (let s = 0; s < NS; s++) if (st[s] < 0) B.push(s); B.forEach((s, j) => { reach[s] = B[Math.min(B.length - 1, j + K)]; }); }
    // a later take keeps a quarter of the window behind the blank it goes on from, as every frame after keeps behind the best
    // state, so the reading may go back from there (a cut in the stop before a going back: al-Husary's teaching mushaf,
    // al-Baqara 168, the cut at 6909.5 s; with the window beginning at that blank the going back to كُلُوا could not be taken,
    // and 36 words were squeezed into 15 s, Ahmad, 11 Dec). Nothing is in those states at the first frame.
    const behind = o.start > 0 ? Math.min(o.start, (o.width || 2000) >> 2) : 0, W = Math.min(o.width || 2000, NS - o.start + behind);
    let lo = o.start - behind, dp = new Float64Array(W).fill(NEG), nx = new Float64Array(W);
    const los = new Int32Array(T), back = new Int16Array(T * W), z = o.start - lo;
    dp[z] = em(0, o.start);
    if (z + 1 < W) dp[z + 1] = em(0, o.start + 1);   // the first take may start in its first blank or its first unit (step 10)
    if (o.start > 0 && st[o.start] < 0 && z + 1 < W) dp[z + 1] = NEG;   // a later take goes on from the blank the take before ended in
    if (o.start === 0 && o.entries) for (const e of o.entries) {   // or from a blank further on, the words before it not read
      if (e - lo < W) dp[e - lo] = Math.max(dp[e - lo], em(0, e));
      if (e + 1 - lo < W && st[e + 1] >= 0) dp[e + 1 - lo] = Math.max(dp[e + 1 - lo], em(0, e + 1));
    }
    los[0] = lo;
    for (let t = 1; t < T; t++) {
      // slide the window: keep a quarter of it behind the best state, never moving back
      // (a pause gives the blanks behind, reached by going back, the same score as the blank the reading is in: of equals
      //  the furthest on is the reading's own place)
      let best = 0; for (let k = 1; k < W; k++) if (dp[k] >= dp[best]) best = k;
      const shift = Math.max(0, Math.min(best - (W >> 2), NS - W - lo));
      if (shift) { dp.copyWithin(0, shift); dp.fill(NEG, W - shift); lo += shift; }
      los[t] = lo;
      for (let k = 0; k < W; k++) {
        const s = lo + k; let v = dp[k], b = 0;   // staying comes before moving, moving before jumping, jumping before going back
        if (k > 0 && dp[k - 1] > v) { v = dp[k - 1]; b = 1; }
        if (k > 1 && st[s] >= 0 && st[s - 1] < 0 && dp[k - 2] > v) { v = dp[k - 2]; b = 2; }
        if (K && st[s] < 0 && !(o.fixed && o.fixed[s]) && (!o.backAt || o.backAt[t])) { const top = Math.min(reach[s], lo + W - 1); for (let a = s + 1; a <= top; a++) if (st[a] < 0 && dp[a - lo] > v) { v = dp[a - lo]; b = s - a; } }
        nx[k] = v === NEG ? NEG : v + em(t, s); back[t * W + k] = b;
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
    const end = los[T - 1] + k, visits = [];
    let s = end, lastT = T - 1;
    for (let t = T - 1; t >= 0; t--) {
      const b = back[t * W + (s - los[t])];
      if (t === 0 || b) { visits.push([s, t, lastT + 1]); lastT = t - 1; }
      s -= b;
    }
    visits.reverse();
    return { end, visits, score: dp[k] };   // score: the path's summed log probability (used to compare readings of one stretch)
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

  const api = { states, take, spoken, BLANK };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Tazmin = api;
})(typeof self !== "undefined" ? self : this);
