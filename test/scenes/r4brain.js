// The AI plays under model-only control for 60 s: a sample every 5 s, stills at 15, 35 and 60 s.
module.exports = async (page, { shot, wait, sample }) => {
  for (let i = 1; i <= 12; i++) { await wait(5); await sample(i * 5 + 's'); if ([3, 7, 12].includes(i)) await shot('r4-brain-' + i * 5); }
};
