---
Status: accepted
---

# Luna is a product, not an SDK

Charted in Wayfinder [#1459](https://github.com/Daanish2003/bot-sdk/issues/1459) and decided in [#1466](https://github.com/Daanish2003/bot-sdk/issues/1466). This repo stops being a reusable SDK that others embed and becomes a finished product, **Luna**, matching a production reference app in experience, features and architecture. How it runs is ADR 0040.

Supersedes ADR 0029 (publishable packages: a Bot core, features and adapters) and ADR 0005 (a copied, stack-agnostic SDK). Amends ADR 0018 (outbound webhooks become a plain product feature, not a Host recipe) and ADR 0039 (the feature hooks stay, as internal boundaries).

- **Nothing is published.** The 17 `@botsdk/*` packages become private and lose their `publishConfig`. They keep their names until one mechanical rename to the product scope, scheduled as the first build step, together with renaming the GitHub repo to `luna`.
- **The seams stay, as internal boundaries.** The core, feature and adapter split, the provider and Channel seams, the Computer provider seam and the setup hooks remain, because the product still needs pluggable Channels, Providers and Computers. They are no longer a public interface with a versioning promise.
- **No embedding Host.** Luna signs in its own users and serves its own routes. The glossary retires **Bot SDK** and **Host** for **Deployment** (one running instance), **Operator** (the person who runs it) and **Admin** (a role inside it). Host credentials becomes Deployment credentials.
- **The name is Luna.** The repo and packages are named `luna` and `@luna/*`. The domain is separate and not fixed to the name: Luna is served from a subdomain of the owner's own domain. Nothing is published to npm, the App Store or the Play Store, so no npm organisation or developer account is needed, and `@luna/*` are private workspace names only.

## Considered Options

- **Keep publishing the packages alongside the product:** two audiences to serve, a public interface to keep stable, and every parity change would also be an SDK release.
- **Rename the packages now:** the layout is still moving, so a rename would be done twice. One pass after the layout settles is cheaper.

## Consequences

- ADR 0029 and ADR 0005 are marked `superseded by ADR 0041`; ADR 0018 and ADR 0039 are marked amended by it.
- Docs, READMEs and the `README` title still say Bot SDK and ai-chat until the rename pass.
- The `Host`-shaped configuration in the web app (`botsdk.config.ts` and the like) is reworked during the build, not here.
