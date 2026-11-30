const { AndroidConfig, withAndroidColors, withAndroidColorsNight } = require('expo/config-plugins');

// The window behind the app after the splash: palette ground for day (values) and night (values-night), so neither theme flashes the other.
const name = 'activityBackground';

module.exports = function withWindowBackground(config, { light, dark }) {
  config = withAndroidColors(config, config => {
    config.modResults = AndroidConfig.Colors.assignColorValue(config.modResults, { name, value: light });
    return config;
  });
  return withAndroidColorsNight(config, config => {
    config.modResults = AndroidConfig.Colors.assignColorValue(config.modResults, { name, value: dark });
    return config;
  });
};
