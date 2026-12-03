const baseConfig = require('./app.json');

module.exports = () => {
  const style = process.env.PI_STUDIO_VISUAL_STYLE === 'pop3d' ? 'pop3d' : 'sculpture';
  const expo = baseConfig.expo;
  if (style !== 'pop3d') {
    return { ...baseConfig };
  }
  return {
    ...baseConfig,
    expo: {
      ...expo,
      icon: './assets/icon-pop3d.png',
      ios: {
        ...expo.ios,
        icon: {
          light: './assets/icon-pop3d.png',
          dark: './assets/icon-pop3d-dark.png',
          tinted: './assets/icon-pop3d-tinted.png',
        },
      },
      android: {
        ...expo.android,
        adaptiveIcon: {
          ...expo.android.adaptiveIcon,
          foregroundImage: './assets/adaptive-icon-pop3d.png',
          backgroundColor: '#1D212B',
        },
      },
    },
  };
};
