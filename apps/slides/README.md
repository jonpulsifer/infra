# slides

## How to trust a computer

`trust-a-computer/` is a family-friendly, approximately eight-minute illustrated
talk about machine trust. It uses the lab's attestation and identity design as
an example, not ElevenLabs infrastructure. The self-contained `index.html` is
served as a kthx site at `https://trust-a-computer.kthx.dev`. Arrow keys or buttons
change slides; N opens speaker notes; printing produces a handout.

To redeploy as the site's owner, run
`kthx init --name trust-a-computer apps/slides/trust-a-computer`, remove the
CLI-generated `SKILL.md`, then run
`kthx deploy apps/slides/trust-a-computer`. Keep the local `kthx.json` for
later deploys; do not commit either generated file.
