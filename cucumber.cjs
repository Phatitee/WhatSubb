module.exports = {
  default: {
    paths: ["tests/bdd/**/*.feature"],
    requireModule: ["tsx/cjs"],
    require: ["tests/bdd/**/*.steps.ts"],
  },
};
