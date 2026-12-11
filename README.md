# @htgabriel/release-kit

Orquestrador de release reutilizável para apps Expo/EAS. Camada fina sobre `eas build`/`eas submit`/`eas update`, mais clientes Node puro (sem Ruby/fastlane) para App Store Connect e Android Publisher: App Review, notas de versão, promoção para produção e rollout.

```bash
npx @htgabriel/release-kit init
```

O wizard pede credencial após credencial — Expo/EAS, App Store Connect API Key, Google Play service account — valida cada uma contra a API real, e escreve `release-kit.config.json` + `.env.release` (gitignored) só no final. É idempotente: rodar de novo corrige só o que falta.

## Comandos

| Comando | Efeito |
|---|---|
| `init` | Wizard completo de setup |
| `credentials [expo\|apple\|google\|sync]` | Refaz uma etapa isolada do wizard |
| `doctor [--channel] [--platform] [--deep]` | Preflight: git, toolchain, auth, versão remota, fingerprint, expo-doctor |
| `version <patch\|minor\|major\|x.y.z> [--push]` | Bump da versão, commit e tag |
| `notes [--version] [--edit]` | Rascunha (a partir dos commits feat/fix) e abre no `$EDITOR` |
| `build --channel <c> --platform <android\|ios> [--cloud]` | `eas build` local (default) ou cloud |
| `submit --channel <c> [--latest\|--path <arquivo>]` | `eas submit` para a faixa de teste |
| `ship --channel <c> --platform <p>` | doctor → build → submit |
| `promote --channel <c> [--platform]` | Play: teste → produção. Apple: reaproveita o rascunho de Review Submission (ou cria um) e envia |
| `rollout --channel <c> --platform android --to <0-1\|complete\|halt>` | Controla o rollout percentual da Play |
| `status --channel <c>` | Estado da review Apple e das faixas/rollout da Play |
| `update --channel <c> [--message]` | OTA via `eas update` |
| `ci init github` | Gera `.github/workflows/release-kit.yml` |

Canais com `protected: true` (produção) são fail-closed: todo comando que os toca exige `--i-know-this-is-production` (não-interativo) ou `--confirm-version <versão exata>`. Sem uma dessas flags, nada publica em produção — nem `build`, nem `submit`, nem `update` OTA.

Sem subcomando, `release-kit` mostra um menu interativo (só com TTY); em CI/non-interactive mostra o help e nunca publica nada.

## Modelo de canais

Cada canal em `release-kit.config.json` mapeia para um build profile do `eas.json` do projeto, mais os identificadores de loja:

```jsonc
"production": {
  "protected": true,
  "buildProfile": "production",
  "submitProfile": "local-validation", // build vai pra produção, submit fica em Internal/TestFlight até promote
  "ios": { "bundleId": "com.example.app", "phasedRelease": true },
  "android": { "package": "com.example.app", "testTrack": "internal", "productionTrack": "production", "initialRollout": 0.1 },
  "ota": { "channel": "production" }
}
```

Modelo: builda uma vez → `submit` para a faixa de teste → valida → `promote` copia para produção (Play) / cria a Review Submission (Apple), sem reupload de binário.

## Suporte por sistema operacional

| Etapa | macOS | Linux | Windows |
|---|---|---|---|
| Build local iOS | ✅ | ❌ | ❌ |
| Build local Android | ✅ | ✅ | ⚠️ só via WSL2 |
| Build cloud, submit, OTA, review, notas, rollout, status | ✅ | ✅ | ✅ |

`doctor` detecta a limitação e sugere `--cloud` ou WSL2 antes de você tentar buildar.

## Status do projeto

v0.x — extraído do release kit interno do Olho no Lance. Os clientes de App Store Connect e Android Publisher são implementações diretas contra a API pública (JWT assinado com `node:crypto`, sem SDK), e ainda **não foram validados ponta a ponta contra contas reais**. Rode `--dry-run` antes de qualquer `promote`/`review` em produção, e reporte discrepâncias.

## Licença

MIT

### Notas pt-BR da faixa de testes

O comando abaixo só altera as notas de um build **já enviado**, sem reupload, App Review, atualização OTA ou promoção. Use o número do build EAS exato enviado; nunca calcule pelo último da lista. Os arquivos continuam em `<notesDir>/<version>/pt-BR.ios.txt` / `pt-BR.play.txt`.

~~~sh
# Antes do build: valida versão/arquivo e confirma acesso de leitura ao app/faixa.
release-kit internal-notes --channel production --platform ios \
  --version 1.1.3 --confirm-version 1.1.3 --preflight
# Depois do envio: espera o build iOS aparecer VALID no TestFlight, sem refazer upload.
release-kit internal-notes --channel production --platform ios \
  --version 1.1.3 --confirm-version 1.1.3 --build-number 194
# Play: use o versionCode devolvido pelo EAS para o AAB enviado à faixa internal.
release-kit internal-notes --channel production --platform android \
  --version 1.1.3 --confirm-version 1.1.3 --build-number 159
~~~

- `--dry-run` é offline: valida a entrada/configuração e o arquivo, sem consultar credenciais. `--preflight` usa as mesmas credenciais de loja do kit (`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_PATH` ou `ASC_KEY_P8_CONTENT`; `GOOGLE_PLAY_JSON_KEY` ou `GOOGLE_PLAY_JSON_CONTENT`). Confirma autenticação e leitura, **não** garante permissão para editar. A chave de upload do EAS não fica automaticamente disponível para este comando.
- No TestFlight, usa app, plataforma iOS, versão e build number; edita só [Beta Build Localizations](https://developer.apple.com/documentation/appstoreconnectapi/beta-build-localizations). Não altera notas da App Store. Se a Apple ainda está processando, tente novamente só este comando com o mesmo número.
- No Play, a API identifica o artefato pelo `versionCode`, não pela string da versão. Fixe o número recebido do envio, na mesma execução ou recibo. Só atualiza a única entrada `completed` da faixa literal `internal` com aquele código exclusivo, preservando o estado e os outros idiomas. Cria e valida um [edit](https://developers.google.com/android-publisher/edits), não o envia para revisão e não cancela revisão em andamento. Notas podem ficar pendentes no Console; não tente contornar uma recusa mudando parâmetros de revisão. Não execute em paralelo com outras edições do mesmo app pela mesma conta de serviço.
