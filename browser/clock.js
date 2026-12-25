// Loaded before the sample server starts, so its reports always describe the
// same day. The clock starts at PRISM_CLOCK and then runs normally.
const Real = Date,
  offset = Real.parse(process.env.PRISM_CLOCK) - Real.now();
globalThis.Date = class extends Real {
  constructor(...args) {
    super(...(args.length ? args : [Real.now() + offset]));
  }
  static now() {
    return Real.now() + offset;
  }
};
