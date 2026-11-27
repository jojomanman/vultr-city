// The model plays for 80 s: a shot and a sample every 8 s (run with "video" for the clip).
module.exports = async (page, { shot, wait, sample }) => {
  for (let i = 1; i <= 10; i++) { await wait(8); await shot('play-' + String(i * 8).padStart(2, '0')); await sample(i * 8 + 's'); }
};
