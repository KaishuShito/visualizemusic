# visualizemusic

趣味で育てる、Shpongle向けのローカル音源ビジュアライザ。

Three.js + Web Audio API で、音の細かい変化を粒子・リング・シーン遷移として描画します。

## Why

- ローカル音源（MP3/WAV/FLAC）でそのまま使える
- 「ただのスペアナ」ではなく、アート鑑賞向けの体験に寄せる
- 途中で止めても、次回すぐ再開できる構成にする

## What it does

- Vite製のWebアプリ
- `CognitiveSceneEngine` による音響解析とシーン遷移
- 3シーン: `Embodiment` / `Abstraction` / `Dissolution`
- UIで手動切替 + Auto-switch
- Bloom / Hue / Intensity 調整
- WebM録画（VP9/Opus, bitrate可変）
- 解析・設計ドキュメントを `docs/` で管理

## Quick start

```bash
git clone https://github.com/KaishuShito/visualizemusic.git
cd visualizemusic
npm install
npm run dev
```

本番ビルド:

```bash
npm run build
npm run preview
```

## Commands

```bash
npm run dev
npm run build
npm run preview
```

## Keyboard Shortcuts

- `[Space]`: Play / Pause
- `[R]`: Start / Stop Recording
- `[1]`: Embodiment
- `[2]`: Abstraction
- `[3]`: Dissolution
- `[A]`: Auto-switch ON/OFF

## Project layout

- `src/algorithms/cognitiveSceneEngine.js`: 解析・シーン判定ロジック
- `src/main.js`: レンダリングとUI制御
- `docs/visual-mapping-gemini.md`: 視覚マッピング戦略
- `docs/audio-feature-design-claude.md`: 高解像度特徴量設計
- `docs/OPERATIONS.md`: 保留/再開の運用メモ

## Notes

- `.env` はコミットしません
- 著作権侵害やDRM回避は対象外（正規購入音源のローカル再生前提）
- 運用詳細は `docs/OPERATIONS.md`

## License

MIT
