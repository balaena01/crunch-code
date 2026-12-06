// Strings the server sends as keys (session summaries, turn notices). Keys: see web/js/i18n.js.
export default {
  ja: {
    'srv.summary.aborted': '■ 中断しました',
    'srv.summary.interrupted': '✗ 中断: サーバーが停止したため、このターンは完了していません',
    'srv.summary.failed': '✗ 失敗しました',
    'srv.summary.gmQuiet': '✓ 確かめた: 伝えることなし',
    'srv.notice.imagesDropped': 'このモデルは画像入力に未対応のため、画像{n}枚はテキストの注記に置き換えました（画像対応のモデルは OPTIONS → MODELS の 🖼 で設定）',
    'srv.notice.noHook': 'この Claude Code はフック（ツールを使う前に知らせる仕組み）を受け付けませんでした。禁則事項で止められるのは、許可を聞いてくる操作だけです（読むだけのツールと、設定で許可したコマンドは止められません）',
    'srv.notice.bgWait': 'Claude Code の裏の作業（{list}）が、まだ動いています。終わると Claude Code が続きを始めるので、このターンは開いたままにします。STOP を押すと、裏の作業ごと止まります',
    'srv.notice.bgContinue': (v) => (v.what ? `裏の作業の知らせで、Claude Code が続きを始めました: ${v.what}` : '裏の作業の知らせで、Claude Code が続きを始めました'),
    'srv.notice.bgCeiling': 'Claude Code の裏の作業（{list}）が、最後のターンから {min} 分たっても終わらなかったので、止めました',
    'srv.notice.cliCancelled': 'Claude Code が {tool} を自分で取り消しました。Crunch Code が許可の問い合わせに答えられなかったためです。ユーザーが断ったのではありません',
    'srv.notice.prevStopped': 'このセッションの前の Claude Code がまだ動いていたので、止めてからこのターンを始めました',
  },
  en: {
    'srv.summary.aborted': '■ Stopped',
    'srv.summary.interrupted': '✗ Stopped: the server shut down before this turn finished',
    'srv.summary.failed': '✗ Failed',
    'srv.summary.gmQuiet': '✓ Checked: nothing to tell',
    'srv.notice.imagesDropped': (v) => `This model has no image input, so ${v.n === 1 ? '1 image was' : `${v.n} images were`} replaced with a text note. (Turn on 🖼 for image models in OPTIONS → MODELS.)`,
    'srv.notice.noHook': 'This Claude Code did not take the hook (it tells us before a tool runs). Prohibitions can stop only what it asks permission for (not its read-only tools, not commands allowed in its settings).',
    'srv.notice.bgWait': "Claude Code's background work ({list}) is still running. When it finishes, Claude Code goes on, so this turn stays open. STOP ends it, background work included.",
    'srv.notice.bgContinue': (v) => (v.what ? `Claude Code goes on after a background task's notice: ${v.what}` : "Claude Code goes on after a background task's notice"),
    'srv.notice.bgCeiling': "Claude Code's background work ({list}) was still running {min} min after its last turn, so it was stopped.",
    'srv.notice.cliCancelled': 'Claude Code cancelled {tool} by itself, because Crunch Code could not answer its question. You did not refuse it.',
    'srv.notice.prevStopped': "This session's earlier Claude Code process was still running. It was stopped before this turn started.",
  },
};
