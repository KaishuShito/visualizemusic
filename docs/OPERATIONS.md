# OPERATIONS

趣味プロジェクトとして「保留しやすく、再開しやすい」運用メモです。

## Daily use

1. `npm install`（初回のみ）
2. `npm run dev`
3. ブラウザで音源を読み込み、調整して録画

## Pause (保留)

1. 作業メモを `docs/` に残す（新しいアイデア、調整したい点）
2. `npm run build` を通して状態を確定
3. GitHubへ push（この時点で再開地点を固定）

## Resume (再開)

1. `git pull`
2. `npm install`
3. `npm run dev`
4. 必要なら `npm run build` で整合性確認

## Current known focus

- 粒子主役のビジュアル階層維持（リングは補助）
- Bloom白飛び回避と発光感の両立
- 微細特徴量と視覚反応の対応強化

## Related design docs

- `docs/visual-mapping-gemini.md`
- `docs/audio-feature-design-claude.md`
