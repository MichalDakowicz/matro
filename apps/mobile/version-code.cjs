// Android installs an update only when this number rises. 0.10.1, the last release with a hand-written one, has 32.
module.exports = version => {
  const [, major, minor, patch] = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(version) || [];
  if (!major) throw new Error(`The version must look like 1.2.3, each number below 1000, but it is ${version}.`);
  return major * 1e6 + minor * 1e3 + Number(patch);
};
