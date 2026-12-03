# Account test tool and instant switches

One owner-only tool for testing DAEX Cloud as any plan, and for flipping the
server switches without a deploy. Every change takes effect on the account's
next read (a few seconds in the apps). Nothing here touches Stripe.

- Script: `scripts/cloud-owner.mjs`
- Routes: `POST /cloud/owner/account`, `POST /cloud/owner/settings`
  (`apps/account-directory/src/cloud/ownerAccounts.ts`)
- Switches: `apps/account-directory/src/cloud/settings.ts`
- Storage: `cloud_accounts.test_*`, `cloud_settings`, `cloud_owner_log`
  (migration 0056)

## Who can use it

Anyone holding `CLOUD_OWNER_TOKEN`: the owner, and agents through DAEX's
secrets (`daex secrets exec`; the old `ade` command name works the same). Agents never print the token:

```bash
daex secrets exec --env CLOUD_OWNER_TOKEN -- node scripts/cloud-owner.mjs show you@example.com
```

### No token yet

The token lives only as a Worker secret, so nobody can read it back. When
`daex secrets list` has no `CLOUD_OWNER_TOKEN`, an agent makes a new one with
the **Rotate the owner token** workflow (`.github/workflows/owner-token.yml`).
It sets a new token on the production Worker (the old one stops working),
checks the server takes it, and returns it encrypted to a key only the agent
holds. The value is never printed:

```bash
dir=$(mktemp -d) && cd "$dir"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out key.pem
openssl pkey -in key.pem -pubout | base64 -w0 > pub.b64
gh workflow run owner-token.yml -f public_key="$(cat pub.b64)"
sleep 5; run=$(gh run list --workflow owner-token.yml --limit 1 --json databaseId --jq '.[0].databaseId')
gh run watch "$run" --exit-status
gh run download "$run" -n owner-token -D .
openssl pkeyutl -decrypt -inkey key.pem -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in owner-token.enc \
  | daex secrets set CLOUD_OWNER_TOKEN --stdin
cd / && rm -rf "$dir"
```

Then `daex secrets exec --env CLOUD_OWNER_TOKEN -- node scripts/cloud-owner.mjs show <account>`
works on every computer of the account. Rotate only when the token is
missing or leaked, never to test.

An account's own sign-in never reaches these routes. Every change is written
to `cloud_owner_log` and shown by `show`.

## Accounts

Name an account by its verified email or its Clerk user id (`user_…`).

| Command | What it does |
|---|---|
| `show <account>` | The real plan, the test, what is in force now, and the last changes |
| `act-as <account> free\|plus\|pro\|max` | The account acts as that plan: computer limit, outside agents, sponsored cards and their notices. Its credits are that plan's, or its own when it has more |
| `limits <account> --computers N --credits N` | Its own computer limit and monthly credits this period, on top of the plan (`limits <account>` with no options clears both). `--credits` counts what the account's DAEX app shows: under Pricing v3 that is 10 per Medium-hour, so Plus reads 1,000. `--hours N` still works and counts old units, one Medium-hour each (`--hours 50` is 500 credits under Pricing v3). `show` prints credits in the account's scale and names it. The DAEX Cloud iPhone draws from those credits: there is no separate iPhone limit |
| `phone <account> on\|off` | On the DAEX Cloud iPhone's beta list, or off it. Not a test: it stays until changed. While `CLOUD_PHONE_ACCESS` is `beta`, `off` stops a running phone (under `all`, the list doesn't decide access). A tester picks their own phones' provider (`auto`, NoMac or Revyl) in a DAEX beta build or with `daex cloud phone-provider` |
| `tester <account> on\|off` | On or off the sponsored testers list |
| `mac <account> on\|off` | On or off the DAEX Cloud Mac's testers list (an email with no account yet waits for one). Not a test: it stays until changed. While `mac_computers` is `testers`, `off` stops the account's Macs and keeps their drives |
| `mac-testers` | The Mac's testers, the emails still waiting, and the switch in force |
| `mac-template [stable\|beta] [--drive <name>] [--min-version <x.y.z>]` | A channel's Mac template drive (`<prefix>template:<channel>`, built with `infra/ade-cloud-mac/build-template.mjs`; refused until NoMac has it) and the DAEX release its Macs start on. `""` clears either; no channel reads both |
| `ad-format <account> below_reply\|above_prompt\|inline\|switch` | Where this account's sponsored cards show: under the reply, docked above the prompt box, or one linked sentence at the end of the reply (`switch`: whatever `gravity_format` says). Not a test: it stays until changed |
| `free-models-meter <account> slowed\|paused\|reset` | Puts the account's DAEX Free Models no-ads meter at that line (`freeModelsMeter.ts`), to see the slowed and paused notices and refusals. Not a test: the account's next ad request in one of those chats resets it. `show` prints the meter, the throttle and whether the GitHub rule locks them |
| `ab [--days N]` | The format A/B scoreboard (default 14 days): per format its weight, accounts held to it, how many said yes or no, cards asked and filled (a turn's first request), its second requests after a send's no card and their fills, hides per card, and Gravity's views, clicks, CTR and revenue for that format's placements |
| `reset <account>` | Back to the real plan |
| `ads-reset <account> [free-models]` | Its ads choice as a new account's, to see the ads notice again: no answer saved, the notice not delivered, no first proof (so the 24 hours start over), no open ads windows; its computers move to the price that leaves. `free-models`: its DAEX Free Models answer, windows and counted proofs too. Not a test: it does not end by itself. `reset` does not touch any of this |

`act-as` and `limits` take `--days N` (default 7, at most 90) and
`--note "why"`. A test ends by itself when its days are up; the minute tick
clears it. The testers list has no end date: take an account off it with
`tester <account> off`.

A userId names an account DAEX Cloud already has (a typo is refused); an email
Clerk verified may be one that never used DAEX Cloud, which then starts on
Free.

### What a test changes, and what it never does

A test changes what the account may do and what it sees: the plan name, the
computer limit, the hours meter and when it stops (never below the account's
own credits unless the test sets them, see below), sponsored cards, and the
outside-agent rule. Billing keeps the real plan: the Stripe
subscription, its charges, extra hours, the period and its renewal. So the
owner's Pro account can act as Free for a week and keep paying for Pro, and a
Free account acting as Max is never charged for Max.

Things that still follow the real plan: idle cleanup's timing and plan
cleanup after a real downgrade (it waits while a test of the plan, computers
or hours runs). Acting as Free also gives the DAEX Cloud iPhone Free's routes (no
second provider, Free's refusals); acting as a paid plan never opens paid routes
to a Free account. The iPhone draws from the credits in force, so a test's hours
reach it too: a running phone is held to the new credits at once (set,
cleared, reset, or the test's end).

Billing counts the real plan's hours, so a test may not give more hours than
that to an account with earned hours or extra hours on: those would be used
for real. The tool refuses it (409); test fewer hours, or use another account.

A test never spends or blocks real credits. The meter of credits used is the
real one, so:

- Acting as a plan with fewer credits keeps the account's own credits. A Max
  account acting as Free still has its 2,000 credits; only the plan name,
  limits, cards and features are Free's.
- To test running out, give the test fewer credits on purpose:
  `limits <account> --hours N`. If that leaves the account out of credits
  while its real plan still has some, the answer carries a warning (the
  script prints it): at the next minute tick its computers that use credits
  stop, its timed wake-ups are cancelled, and it gets the out-of-credits
  email. Extra credits are off under a Free test, so a paid account already
  past its plan's credits gets the same warning.
- A paid account acting as Free sees the Free rule's question and notices,
  but its Small stays unlimited. To see Small use credits for real, use a
  real Free account.
- When a test changes or ends (`reset` or its days are up), the credits
  warnings the account is no longer past start over, so the real 80%, 95%
  and out-of-credits emails still come later.

## Switches

| Key | Values | Deploy ceiling | What it does |
|---|---|---|---|
| `gravity_ads` | `off`, `testers`, `all` | `GRAVITY_ADS` | Sponsored cards, the Index and the Free rule: nobody, the testers list, or every Free account |
| `gravity_live` | `off`, `on` | `GRAVITY_LIVE=1` | Real ads instead of Gravity's free test ads |
| `gravity_inference` | `off`, `testers`, `all` | `GRAVITY_INFERENCE` (and both `GRAVITY_INFERENCE_KEY` and `GRAVITY_API_KEY` set) | DAEX Free Models on any plan: nobody, the testers list, or everyone; `all` reaches non-testers only while `gravity_live` is in force |
| `free_models_fallback` | `off`, `on`, `only` | `FREE_MODELS_FALLBACK` (and `OPENROUTER_FREE_MODELS_KEY` set) | DAEX Free Models' paid fallback: at `on`, a call Gravity's capacity refused goes to a host DAEX pays for, under the two limits below; at `only`, every call for a model the fallback serves goes there first (to check it after a release, or through a Gravity outage), and Gravity takes the rest and any call with no room. Off: such a call waits for Gravity, as before. From `only` back to `on`, a chat returns to Gravity at most 10 minutes after its stretch began |
| `free_models_fallback_daily_usd` | `20`, `5`, `10`, `40`, `80` | none | The fallback's spend a UTC day for every account together, in dollars. Past it, calls wait for Gravity until midnight UTC. The owner is emailed at half and at the whole of it |
| `free_models_fallback_account_daily_usd` | `5`, `1`, `2`, `10`, `20` | none | The fallback's spend a UTC day for one account, in dollars |
| `mac_computers` | `off`, `testers`, `all` | `MAC_COMPUTERS` | The DAEX Cloud Mac: nobody, the Mac's testers list, or every account. At `off` no answer says anything of the Mac; going back stops every running Mac and keeps its drive under the normal cleanup clock. Off too without `NOMAC_API_KEY` |
| `mac_idle_stop_minutes` | `5`, `3`, `10`, `15` | none | How long a Mac waits with no work before it stops (its drive stays) |
| `gravity_format` | `below_reply`, `above_prompt`, `inline`, `split` | none | Where cards show for every account; `split` holds each account to one of the three by its id (the same on every machine). An account set with `ad-format` keeps its own |
| `gravity_format_split` | `70-20-10`, `80-15-5`, `60-25-15`, `50-30-20`, `34-33-33` | none | Under `split`, the share of new accounts for under the reply, inline and above the prompt box, in that order. An account keeps the format it was first given (`cloud_sponsored_formats`), so a change moves only accounts ads reach for the first time |
| `gravity_timed_cards` | `off`, `testers`, `all` | `GRAVITY_CARDS` | Timed cards: while a turn runs in a chat that shows cards and a person is there, one card docked above the prompt box every `gravity_timed_minutes`, only in a turn whose own ask at its send the server kept (12 hours, before its reply's end), with an ad price proof for the targets that ask named. The reply's card and its proof are unchanged. At `off` every answer and row is the same as before |
| `gravity_routed_cards` | `off`, `testers`, `all` | `GRAVITY_CARDS` | Routed cards: a card in the chat whose agent started a lane on DAEX Cloud (on any of the person's computers), for that lane's computer, once the lane's own computer saved its chat, while ads are on. Its proof counts for that computer only, whatever the partner answers, and buys one ad window. At `off` every answer and row is the same as before |
| `gravity_timed_minutes` | `15`, `5`, `10`, `20`, `30`, `45`, `60` | none | Minutes after a chat's last card request or sent message before its timed card is due, and between two timed cards on one computer or phone, by the server's clock |
| `gravity_card_gap_minutes` | `5`, `2`, `3`, `10`, `15`, `30` | none | At most one timed or routed card per account in this many minutes, across its chats and devices (a routed ask a minute after one that showed no card) |
| `gravity_card_daily` | `60`, `20`, `30`, `40`, `90`, `120` | none | Timed card requests one account may make a UTC day (`card_request`), apart from a reply's 120 |
| `gravity_routed_daily` | `96`, `24`, `48`, `72`, `120`, `144`, `192` | none | Routed card requests one account may make a UTC day (`routed_request`) |
| `gravity_active_minutes` | `5`, `2`, `3`, `10`, `15`, `30` | none | A timed or routed ask needs key or pointer input in the window within this many minutes (the app's word, like the card's place on screen). Never the reply's ask |

```bash
node scripts/cloud-owner.mjs settings
node scripts/cloud-owner.mjs set gravity_ads testers --note "ads test on the owner's account"
```

A switch with no row reads `off`. A deploy variable is the highest its switch
may go: `GRAVITY_ADS=off` in `wrangler.jsonc` is a hard off whatever the switch
says. Turning ads on (which also turns on the Free rule) or real ads for real
users is the owner's call, asked for each time.

`gravity_inference` (DAEX Free Models, `freeModels.ts`) is off whatever it
says until `GRAVITY_INFERENCE_KEY` is a Worker secret and `GRAVITY_INFERENCE`
is set in the deploy's vars; `settings` shows `off (no key)` as its ceiling
then. To try them on your own account first: add yourself with `tester <you>
on`, then `set gravity_inference testers`. Testers get them under test ads;
everyone else needs `all` with `gravity_live` on.

### The Free rule

The Free rule is part of the ad switch. A Free account that the ad switch
reaches runs Small computers without hours only while it said yes to
ads and, in the last 7 days, an ad was asked for from the US
under a finished reply in one of its DAEX Cloud chats (any answer, a test ad
or none to show included). The yes itself (the US notice's or one in
Settings), an open chat with no reply and a terminal don't count: after a new
yes, Small uses credits until the first finished reply's ad. A paid account acting as Free sees the rule's question and
notices, but is never charged by it. A no, or no answer yet (outside the card
countries, or never asked), has Small use half a Medium-hour an hour. Accounts
the ad switch doesn't reach are untouched, so with `gravity_ads=testers` only
the testers see the rule. A no is asked again two weeks later
(`SPONSORED_REASK_MS`), and at once when it came before the ad switch last
changed; until the person answers, it still counts as a no. A yes from outside the card countries is refused (403): there are
no cards to show there, so Small keeps using hours.

### Where cards start on

In `GRAVITY_DEFAULT_ON_COUNTRIES` (default `US`; set it empty to ask
everywhere), Free accounts are not asked first. The first cloud chat (or
Settings › DAEX Cloud) tells the person sponsored cards are on, with **Turn
off** beside it, and saves that as a yes of its own kind (`source = notice`),
so Small is free from then on. This is the opt-out model US privacy laws
allow; the UK's needs a yes first, so every other country is asked.
California is asked too (`ASK_FIRST_REGIONS`, read from Cloudflare's
`regionCode`; a US request with no state is asked): there free Small for
the cards is a financial incentive, which needs a yes before it starts.

- The notice's yes holds only while the person is in one of those countries.
  From anywhere else (they travelled) the account reads as unanswered there:
  no cards go to Gravity, and the person is asked.
- A browser that sends Global Privacy Control (`Sec-GPC: 1`) is asked
  instead, never told. From the US it also opts the whole account out: the
  first look turns no answer or a yes into a no (`source = gpc`) on every
  device, and Settings says why. A yes then given from that browser holds
  there (`gpc = 1`).
- A no given there holds 12 months (`SPONSORED_OPT_OUT_HOLD_MS`, California's
  rule), whatever the switch does. A no given anywhere else is asked again
  after two weeks, as above.
- A notice never overwrites an answer that still holds.
- After a no in the US, or from a US browser with Global Privacy Control,
  the state carries `confirmYes`: a yes from the question or Settings asks
  once more before it is saved (California's two-step opt-in after an
  opt-out). Elsewhere a yes after a no is one click.

Every answer records where it was given (`country`).

### Countries

Cards go only to viewers in `GRAVITY_COUNTRIES` (default `US,CA,GB,AU`, where Gravity fills real ads), read from
Cloudflare's `cf.country` for the viewer's own connection; where the DAEX Cloud
computer runs does not matter. While ads are test ads (`gravity_live` off), an
account on the testers list skips that check for cards, so the owner can test
from anywhere. Real ads keep it for everyone, and so does the Index: it has no
test mode, so a tester abroad gets no Index picks.

Small's rate is changed on the computer's row (the time so far is charged at
the old rate), at once after a yes or no, a test change or a switch flip, and
by every minute tick for any account still on the wrong rate (a deploy
variable's hard off, or what a flip's 20 seconds didn't reach).

While it is on, the hours emails and the out-of-hours message stop saying
Small keeps working to an account whose Small uses hours.

## Lifecycle emails

Route `POST /cloud/owner/lifecycle`
(`apps/account-directory/src/lifecycleEmail/`, migration 0089). Every campaign
starts off; `LIFECYCLE_EMAILS=0` (a Worker var) stops every send.

| Command | What it does |
|---|---|
| `lifecycle-status` | Each campaign, on or off, and its send log by outcome |
| `lifecycle-set <campaign> on\|off` | Turns a campaign on or off. The cron (minute 7 of every ten) runs the `cron` campaigns that are on |
| `winback <recipients.csv> [--confirm]` | The win-back email for the CSV's `user_id` column, 50 accounts a request. Without `--confirm` it is a dry run: what each account would get, nothing written or sent. `--confirm` needs `lifecycle-set winback on` |

Every send re-checks the account (deleted, internal, opted out of all tips or
of the campaign's category, already sent, the cap of 1 email in 3 days and 2
in 7 days, the day-2 welcome email included) and holds out a fixed ~10% per
campaign (logged `held_out`, no email). The CSV stays outside the repo.

## Testing ads end to end

1. `tester <you> on`, then `act-as <you> free` (a paid account sees no cards).
2. `set gravity_ads testers`.
3. Open a chat on one of your DAEX Cloud computers, finish a reply, answer the
   one-time question (from the US: read the notice that cards are on).
   Gravity's test ads say "Sponsored · test".
4. Optional: answer no to see the Free rule's notices.
   DAEX Free Models: to see the GitHub lock, use a Free account whose GitHub
   account is younger than 30 days (or has none); to see the no-ads
   notices, `free-models-meter <you> slowed` or `paused`, then let an ad
   show in one of those chats to reset it. On a paid account
   acting as Free, Small still uses no credits; to see it use credits, test
   on a real Free account.
5. When done: `reset <you>`, `tester <you> off`, and `set gravity_ads off`
   unless the owner wants it left on.

### Timed and routed cards

Both need `GRAVITY_CARDS` in the deploy's vars (unset is a hard off) and ads
on for the account (steps 1 to 3 above, the notice seen), from a desktop
build that sends Pricing v3.

1. `set gravity_timed_cards testers` and, for routed cards,
   `set gravity_routed_cards testers`. For a quicker check, `set
   gravity_timed_minutes 5` and `set gravity_card_gap_minutes 2`.
2. Timed: send a message that starts a long turn in a chat on one of your
   DAEX Cloud computers (or one holding the cloud iPhone) with the window in
   front, and stay in the window (key or pointer input). After the minutes,
   one card docks above the prompt box while the turn runs, then one every
   few minutes. A turn whose message went with the window hidden gets none
   (`no_turn`), and none comes after the reply's end.
3. Routed: in a chat, have its agent start a lane on DAEX Cloud. Once the
   lane's computer has saved its own chat (after its first turn), while that
   lane works and its chat is not on a screen, the parent chat shows a card
   naming the lane as its ad time is ending; the lane's computer moves to the
   price with ads once the request went (`proved`), card or none.
4. The owner's daily report (`sponsoredReport.ts`) counts them as timed and
   routed card requests, fills and hides on its Sponsored line, apart from a
   reply's.
5. When done: `set gravity_timed_cards off`, `set gravity_routed_cards off`,
   and put the minutes and gap back to `15` and `5`.
