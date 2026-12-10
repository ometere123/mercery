# Third-party notices

Mercery’s original implementation is licensed under the MIT License in the
repository root. This file records the dependency license review for the
December 10, 2026 release. Exact versions in `pnpm-lock.yaml` are the
authoritative dependency set; each package’s own license and notice files are
included in its published distribution.

## Review method

The inventory was generated with `pnpm licenses list --json` after a frozen
workspace install. The release check is reproducible with:

```sh
pnpm license:check
```

The review found the following SPDX expressions and no unknown expressions:

| License | Packages in the resolved tree |
| --- | ---: |
| MIT | 70 |
| MIT OR Apache-2.0 | 4 |
| Apache-2.0 | 7 |
| ISC | 4 |
| LGPL-3.0-or-later | 1 |
| CC-BY-4.0 | 1 |
| BSD-3-Clause | 2 |
| BSD-2-Clause | 1 |
| 0BSD | 1 |
| Unlicense | 3 |

## Non-MIT and dual-licensed dependencies

The following packages are the non-MIT or dual-licensed entries in the
resolved build. They are used as unmodified third-party dependencies.

| Package | Version(s) | License | Attribution / source |
| --- | --- | --- | --- |
| `@cloudflare/kv-asset-handler` | 0.3.4 | MIT OR Apache-2.0 | Cloudflare Workers SDK, https://github.com/cloudflare/workers-sdk |
| `@cloudflare/unenv-preset` | 2.0.2 | MIT OR Apache-2.0 | Cloudflare Workers SDK, https://github.com/cloudflare/workers-sdk |
| `@cloudflare/workers-types` | 4.20260702.1 | MIT OR Apache-2.0 | Cloudflare Workers SDK, https://github.com/cloudflare/workers-sdk |
| `wrangler` | 3.114.17 | MIT OR Apache-2.0 | Cloudflare Workers SDK, https://github.com/cloudflare/workers-sdk |
| `@cloudflare/workerd-linux-64` | 1.20250718.0 | Apache-2.0 | Cloudflare workerd, https://github.com/cloudflare/workerd |
| `@img/sharp-linux-x64` | 0.33.5, 0.35.6 | Apache-2.0 | sharp project, https://github.com/lovell/sharp |
| `@swc/helpers` | 0.5.15 | Apache-2.0 | SWC, https://github.com/swc-project/swc |
| `detect-libc` | 2.1.2 | Apache-2.0 | https://github.com/lovell/detect-libc |
| `sharp` | 0.33.5, 0.35.6 | Apache-2.0 | https://github.com/lovell/sharp |
| `typescript` | 5.9.3 | Apache-2.0 | Microsoft TypeScript, https://github.com/microsoft/TypeScript |
| `@esbuild-plugins/node-globals-polyfill` | 0.2.3 | ISC | https://github.com/remorses/esbuild-plugins |
| `@esbuild-plugins/node-modules-polyfill` | 0.2.2 | ISC | https://github.com/remorses/esbuild-plugins |
| `picocolors` | 1.1.1 | ISC | https://github.com/alexeyraspopov/picocolors |
| `semver` | 7.8.6 | ISC | https://github.com/npm/node-semver |
| `@img/sharp-libvips-linux-x64` | 1.0.4, 1.3.5 | LGPL-3.0-or-later | libvips, https://github.com/libvips/libvips |
| `caniuse-lite` | 1.0.30001832 | CC-BY-4.0 | Browserslist data, https://github.com/browserslist/caniuse-lite |
| `source-map` | 0.6.1 | BSD-3-Clause | https://github.com/mozilla/source-map |
| `source-map-js` | 1.3.0 | BSD-3-Clause | https://github.com/7rulnik/source-map-js |
| `glob-to-regexp` | 0.4.1 | BSD-2-Clause | https://github.com/fitzgen/glob-to-regexp |
| `tslib` | 2.9.1 | 0BSD | https://github.com/microsoft/TypeScript |
| `get-source` | 2.0.12 | Unlicense | https://github.com/Andarist/get-source |
| `printable-characters` | 1.0.42 | Unlicense | https://github.com/ehmicky/printable-characters |
| `stacktracey` | 2.2.0 | Unlicense | https://github.com/xpl/stacktracey |

All other resolved packages are MIT-licensed, including the direct runtime
libraries used by the web application, protocol package, SDK, and Worker.
Their copyright notices remain available in the installed and packed package
distributions.

## Reused code and challenge compliance

Mercery does not copy source code, assets, or package files from third-party
applications. Product research and visual review are not code reuse. No code
from Tally, Syncly, or any other unrelated repository is included in this
release. The only externally sourced implementation material is consumed via
the pinned dependencies listed above.

This notice is an attribution record, not a replacement for the license text
distributed by each dependency. Reviewers should consult the lockfile and the
package-local notices for the complete transitive inventory.
