# Third-Party Open Source Licenses

Ruyi (如意) is built upon open-source software. In accordance with the terms of their respective licenses, the full copyright notices and license texts are preserved below.

---

## 1. Opensky (MIT License)

Ruyi is derived from and extends the open-source **Opensky** project (`https://github.com/saadkamal/opensky`).

```text
MIT License

Copyright (c) 2026 Saad Kamal and Opensky contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. Runtime Dependencies

- **Electron** — MIT License (Copyright (c) Electron contributors / GitHub Inc.)
- **koffi** — MIT License (Copyright (c) Niels Martignène)
- **ws** — MIT License (Copyright (c) 2011 Einar Otto Stangvik)
- **electron-updater** — MIT License (Copyright (c) 2015 Loopline Systems)
- **@tesseract.js-data/eng** — MIT License
- **tesseract-wasm** — BSD-2-Clause License (Copyright (c) Robert Knight)

---

## 3. mili-tts (Apache License 2.0)

Ruyi bundles local Mandarin text-to-speech runtime and voice assets from **mili-tts** (`https://github.com/kevinzhow/mili-tts`, `https://huggingface.co/kevinzhow/mili-tts`).

```text
mili-tts (Python package `mili_tts`, Mandarin module `mili_tts.mili_tts_zh`)
Copyright 2026 Kevin Zhou and contributors

Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0).

Upstream and third-party notices:

1. Acoustic network, source-filter vocoder, training skeleton, and runtime wire format:
   - simulacra-inc/chibi-tts (MIT / Apache License 2.0) — https://github.com/simulacra-inc/chibi-tts
     (derived from tiny-voca by Muhammed Nazeem / n4ze3m, Apache License 2.0 — https://github.com/n4ze3m/tiny-voca)
   - simulacra-inc/chibi-runtime (MIT / Apache License 2.0) — https://github.com/simulacra-inc/chibi-runtime
     (layout-2 GGUF wire-format header keys)

2. Mandarin text segmentation, pinyin lexicons, and Traditional-to-Simplified tables:
   - jieba-rs and jieba dictionary (MIT License) — https://github.com/messense/jieba-rs
   - mozillazg/pinyin-data and mozillazg/phrase-pinyin-data (MIT License) —
     https://github.com/mozillazg/pinyin-data
     https://github.com/mozillazg/phrase-pinyin-data
   - BYVoid/OpenCC TSCharacters and TSPhrases (Apache License 2.0) — https://github.com/BYVoid/OpenCC

3. Open training corpora, alignment tools, and teacher resources:
   - AISHELL-3 Mandarin multi-speaker speech corpus (OpenSLR SLR93, Apache License 2.0) — https://www.openslr.org/93/
   - Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign and Qwen/Qwen3-TTS-12Hz-1.7B-Base (Apache License 2.0; synthetic voice teacher for `suqing`, `linxi`, and `luchuan`)
   - kakaobrain/g2pM Chinese Polyphone with Pinyin (CPP) benchmark (Apache License 2.0) and Wikipedia Chinese (CC-BY-SA-4.0 / Apache-2.0) distilled disambiguation data for `mili-yomi-zh`
   - Montreal Forced Aligner (`mandarin_mfa` v3.0, MIT License) — https://github.com/MontrealCorpusTools/Montreal-Forced-Aligner
```
