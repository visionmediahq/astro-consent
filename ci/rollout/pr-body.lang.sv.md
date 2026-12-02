## Vad ändras

- Samtyckesbannern, platshållarna för externt innehåll och länkarna i sidfoten är nu på sidans språk på sajtens sidor på {{langNames}} ({{langFolders}}). Förut var de svenska där. De svenska sidorna ser ut som förut.
- Sajtens egna filer som visar bannern, länkarna och platshållarna får sidans språk (`lang`). Inga nya filer.{{#policyurls}}
- `src/data/privacy.json`: länken till integritetspolicyn går till policyn på samma språk: {{policyUrls}}.{{/policyurls}}{{#nopolicy}}
- På {{noPolicy}} hittades ingen integritetspolicy på det språket, så länken där går till den svenska.{{/nopolicy}}{{#install}}
- `@visionmediahq/astro-consent` uppdateras från {{fromVersion}} till {{toVersion}}, som har texterna på de här språken.{{/install}}
- Ett val gäller på alla språk: den som redan valt på en svensk sida får inte frågan igen på de andra språken.{{#reask}}
- **Alla besökare får frågan om samtycke igen efter mergen.** Versionen av samtyckestexterna (`CONSENT_VERSION`) är ny i den nya versionen av paketet.{{/reask}}{{#noreask}}
- Ingen besökare får frågan igen: samtyckestexterna (`CONSENT_VERSION`) är desamma.{{/noreask}}
{{#sitetexts}}
Sajtens egna texter i platshållarna (`title`) visas som de är skrivna. Kontrollera att de är på sidans språk:

{{siteTexts}}
{{/sitetexts}}
Filer:

{{files}}

## Så testar du

{{langSteps}}

## Kontroller

Kontrollerat lokalt med `ci/rollout` ({{tool}}):

{{steps}}

Skärmbilder (360/1280 px):

{{screenshots}}

**Mergas efter verifiering och livekontroll.**

## Relaterade ärenden

{{issues}}
