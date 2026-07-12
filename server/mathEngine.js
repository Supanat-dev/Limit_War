// Math Engine: Limits of Functions question bank + dynamic choice generation
// All answers are validated server-side. Clients only ever receive display strings.

const QUESTIONS = [
  { text: 'lim(x→0) 3x² + 7x − 12', tex: '\\lim_{x \\to 0}\\left(3x^{2} + 7x - 12\\right)', value: -12 },
  { text: 'lim(x→−1) x⁵ − 2x', tex: '\\lim_{x \\to -1}\\left(x^{5} - 2x\\right)', value: 1 },
  { text: 'lim(x→3) (x + 1) / (2x − 5)', tex: '\\lim_{x \\to 3}\\frac{x + 1}{2x - 5}', value: 4 },
  { text: 'lim(x→4) √(√x + 7)', tex: '\\lim_{x \\to 4}\\sqrt{\\sqrt{x} + 7}', value: 3 },
  { text: 'lim(x→−2) (5x² − 4)³', tex: '\\lim_{x \\to -2}\\left(5x^{2} - 4\\right)^{3}', value: 4096 },
  { text: 'lim(x→3) (8x + 9) / (2x² − 6)', tex: '\\lim_{x \\to 3}\\frac{8x + 9}{2x^{2} - 6}', value: 2.75 },
  { text: 'lim(x→3) (x² − 2x − 3) / (x² − 9)', tex: '\\lim_{x \\to 3}\\frac{x^{2} - 2x - 3}{x^{2} - 9}', frac: [2, 3] },
  { text: 'lim(x→−5) (x² − 25) / (x + 5)', tex: '\\lim_{x \\to -5}\\frac{x^{2} - 25}{x + 5}', value: -10 },
  { text: 'lim(x→3) (x² − x − 6) / (x − 3)', tex: '\\lim_{x \\to 3}\\frac{x^{2} - x - 6}{x - 3}', value: 5 },
  { text: 'lim(x→2) (x² + 4x − 12) / (x − 2)', tex: '\\lim_{x \\to 2}\\frac{x^{2} + 4x - 12}{x - 2}', value: 8 },
  { text: 'lim(x→4) (x² − 9x + 20) / (x² − 3x − 4)', tex: '\\lim_{x \\to 4}\\frac{x^{2} - 9x + 20}{x^{2} - 3x - 4}', value: -0.2 },
  { text: 'lim(x→3) (x³ − 27) / (x − 3)', tex: '\\lim_{x \\to 3}\\frac{x^{3} - 27}{x - 3}', value: 27 },
  { text: 'lim(x→13) (x² − 169) / (x² − 11x − 26)', tex: '\\lim_{x \\to 13}\\frac{x^{2} - 169}{x^{2} - 11x - 26}', frac: [26, 15] },
  { text: 'lim(x→20) ∛(130x + 144)', tex: '\\lim_{x \\to 20}\\sqrt[3]{130x + 144}', value: 14 },
  { text: 'lim(x→−4) (x⁴ + 2x)(x² − x)', tex: '\\lim_{x \\to -4}\\left(x^{4} + 2x\\right)\\left(x^{2} - x\\right)', value: 4960 },
];

// level → { choices, reward (coins), penalty (ms of UI lockout) }
const LEVELS = {
  1:      { choices: 2, reward: 30,  penalty: 3000 },
  2:      { choices: 4, reward: 50,  penalty: 5000 },
  3:      { choices: 6, reward: 100, penalty: 10000 },
  type:   { choices: 0, reward: 200, penalty: 20000 },
};

function fmtNumber(v) {
  // trim float noise: -0.2, 2.75 stay short
  const rounded = Math.round(v * 100) / 100;
  return String(rounded);
}

function questionValue(q) {
  return q.frac ? q.frac[0] / q.frac[1] : q.value;
}

function questionDisplay(q) {
  return q.frac ? `${q.frac[0]}/${q.frac[1]}` : fmtNumber(q.value);
}

// Turns a plain display string ("26/15", "-0.2", "4096") into LaTeX so
// fractions render as \frac{}{} instead of a slash.
function displayToTex(display) {
  const m = display.match(/^(-?)(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
  if (!m) return display;
  const [, neg, n, d] = m;
  return `${neg}\\frac{${n}}{${d}}`;
}

// Build a pool of realistic-looking wrong answers for a question.
function distractorPool(q) {
  const out = [];
  if (q.frac) {
    const [n, d] = q.frac;
    const cands = [
      [n + 1, d], [n - 1, d], [n, d + 1], [n, d - 1],
      [d, n], [-n, d], [n + 2, d], [n, d + 2], [n * 2, d],
    ];
    for (const [cn, cd] of cands) {
      if (cd === 0 || cn === 0) continue;
      if (cn / cd === n / d) continue;
      const disp = `${cn}/${cd}`;
      if (!out.includes(disp)) out.push(disp);
    }
  } else {
    const v = q.value;
    const isInt = Number.isInteger(v);
    const step = isInt ? 1 : (Math.abs(v) < 1 ? 0.1 : 0.25);
    const cands = [
      v + step, v - step, v + 2 * step, v - 2 * step,
      -v, v + 3 * step, v - 3 * step, v * 2, v + 4 * step, v - 4 * step,
    ];
    for (const c of cands) {
      if (Math.abs(c - v) < 1e-9) continue;
      const disp = fmtNumber(c);
      if (disp !== fmtNumber(v) && !out.includes(disp)) out.push(disp);
    }
  }
  return out;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

let qidCounter = 1;

// Returns { public: {qid, level, text, choices|null}, secret: {value, correctIndex, reward, penalty} }
function generateQuestion(level) {
  const cfg = LEVELS[level];
  if (!cfg) return null;
  const q = QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)];
  const qid = `q${qidCounter++}`;
  const correctDisplay = questionDisplay(q);
  const value = questionValue(q);

  if (level === 'type') {
    return {
      public: { qid, level, text: q.text, tex: q.tex, choices: null, choicesTex: null },
      secret: { value, correctIndex: -1, reward: cfg.reward, penalty: cfg.penalty },
    };
  }

  const pool = shuffle(distractorPool(q));
  const choices = [correctDisplay, ...pool.slice(0, cfg.choices - 1)];
  shuffle(choices);
  const choicesTex = choices.map(displayToTex);
  return {
    public: { qid, level, text: q.text, tex: q.tex, choices, choicesTex },
    secret: { value, correctIndex: choices.indexOf(correctDisplay), reward: cfg.reward, penalty: cfg.penalty },
  };
}

// Parse typed answers: accepts "a/b" fractions or plain decimals.
function parseTypedAnswer(text) {
  if (typeof text !== 'string') return NaN;
  const s = text.trim().replace(/\s+/g, '').replace('−', '-');
  const fracMatch = s.match(/^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/);
  if (fracMatch) {
    const d = parseFloat(fracMatch[2]);
    if (d === 0) return NaN;
    return parseFloat(fracMatch[1]) / d;
  }
  return parseFloat(s);
}

function checkTypedAnswer(secret, text) {
  const v = parseTypedAnswer(text);
  if (!Number.isFinite(v)) return false;
  return Math.abs(v - secret.value) < 0.02;
}

module.exports = { LEVELS, generateQuestion, checkTypedAnswer };
