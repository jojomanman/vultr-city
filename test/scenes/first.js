// First look: does it render, what does the model do in its first 25 s, fps.
module.exports = async (page, { shot, wait, sample }) => {
  await wait(4); await shot('a-start'); await sample('4s');
  await wait(8); await shot('b-12s'); await sample('12s');
  await wait(12); await shot('c-24s'); await sample('24s');
};
