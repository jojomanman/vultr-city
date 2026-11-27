// The live build under model-only control: a still of the HUD (plan graph + raw inputs) after 20 s.
module.exports = async (page, { shot, wait, sample }) => {
  await wait(12); await shot('r4-controls-hud-12'); await wait(8); await shot('r4-controls-hud'); await sample('20s');
};
