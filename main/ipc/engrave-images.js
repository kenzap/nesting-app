'use strict';

const { dialog, ipcMain, Menu, nativeImage } = require('electron');
const path = require('path');
const { t } = require('../i18n');

const PREVIEW_PX = 256;

// The picture chosen for a part (files-pane image button): where it is, its
// size, and a small PNG for the on-screen previews. G-code export reads the
// file again at full size (export-dxf.js).
function describeImage(file) {
  const image = nativeImage.createFromPath(file);
  if (image.isEmpty()) return { error: t('images.unreadable', { name: path.basename(file) }) };
  const { width, height } = image.getSize();
  const scale = Math.min(1, PREVIEW_PX / Math.max(width, height));
  const preview = image.resize({
    width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good',
  }).toDataURL();
  return { image: { path: file, name: path.basename(file), width, height, preview } };
}

function registerEngraveImagesIpc({ getMainWindow }) {
  // A part without a picture goes straight to the file dialog; one with a
  // picture first offers Place… / Change… / Remove at the button.
  ipcMain.handle('choose-engrave-image', async (_event, { hasImage = false, x = 0, y = 0 } = {}) => {
    if (hasImage) {
      const action = await new Promise(resolve => {
        let chosen = null;
        const pick = value => () => { chosen = value; resolve(value); };
        Menu.buildFromTemplate([
          { label: t('images.place'), click: pick('place') },
          { label: t('images.change'), click: pick('change') },
          { label: t('images.remove'), click: pick('remove') },
        ]).popup({
          window: getMainWindow(),
          x: Math.round(Number(x) || 0),
          y: Math.round(Number(y) || 0),
          callback: () => setTimeout(() => resolve(chosen), 100),
        });
      });
      if (action === 'remove') return { remove: true };
      if (action === 'place') return { place: true };
      if (action !== 'change') return null;
    }
    const result = await dialog.showOpenDialog(getMainWindow(), {
      title: t('images.choose'),
      properties: ['openFile'],
      filters: [{ name: t('images.filter'), extensions: ['png', 'jpg', 'jpeg'] }],
    });
    if (result.canceled || !result.filePaths?.[0]) return null;
    return describeImage(result.filePaths[0]);
  });
}

module.exports = { registerEngraveImagesIpc };
