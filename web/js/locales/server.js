// Strings the server sends as keys (session summaries, turn notices). Keys: see web/js/i18n.js.
export default {
  ja: {
    'srv.summary.aborted': '■ 中断しました',
    'srv.summary.interrupted': '✗ 中断: サーバーが停止したため、このターンは完了していません',
    'srv.summary.failed': '✗ 失敗しました',
    'srv.notice.imagesDropped': 'このモデルは画像入力に未対応のため、画像{n}枚はテキストの注記に置き換えました（画像対応のモデルは OPTIONS → MODELS の 🖼 で設定）',
  },
  en: {
    'srv.summary.aborted': '■ Stopped',
    'srv.summary.interrupted': '✗ Stopped: the server shut down before this turn finished',
    'srv.summary.failed': '✗ Failed',
    'srv.notice.imagesDropped': (v) => `This model has no image input, so ${v.n === 1 ? '1 image was' : `${v.n} images were`} replaced with a text note. (Turn on 🖼 for image models in OPTIONS → MODELS.)`,
  },
};
