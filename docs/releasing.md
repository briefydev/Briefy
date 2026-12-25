# Landing and releasing

How a change reaches `main`, how a release goes out, and how to go back from a bad one. For maintainers; nothing here
changes how Briefy runs.

## Landing on main

A pull request runs the static gates and the tests nearest to its change. That is quick, and it does not prove the
rest: two pull requests can each be green and be red together. So `main` takes a commit only from GitHub's merge
queue. The queue builds the commit `main` would get, and CI runs the gates, the whole suite and the evals on that
exact commit (`merge_group` in `.github/workflows/ci.yml`). If any of them is red the pull request leaves the queue
and `main` does not move.

One check carries the verdict, for a pull request and for the queue: **`landable`**. It always runs, and it is red
unless every job owed passed. It exists because GitHub reads a skipped check as passed, and a test shard that never
started has no name a setting could require.

### Repository settings

The workflow cannot turn these on. They are a ruleset on `main`, in **Settings → Rules → Rulesets**:

| Setting | Value |
|---|---|
| Require a pull request before merging | on |
| Require status checks to pass | on, with one required check: `landable` |
| Require merge queue | on, merge method squash, "only merge non-failing pull requests", build concurrency 2 |
| Bypass list | empty, so an administrator's push is held to it too |

Each queue build takes 6 jobs at once, so two builds fit GitHub's limit of 20 with room for pull requests.

Require no other check by name. A check that does not run for `merge_group` — the CLA bot's, a single test shard —
would leave every queued pull request waiting for it.

The whole suite also runs on `main` in a batch, at most every two hours and only when `main` moved, and a red run
names its suspects. Once a week it runs on macOS, which the queue does not.

A job that is red on `main` itself is red in every queue build, so nothing lands until a pull request that fixes it
does.

## Releasing

Tag `v<version>` on a commit of `main`, where `<version>` is the one `package.json` says, and push the tag. A small
release on top of the newest released version can be tagged on its own branch `release/<version>` instead. Never use that
for a version lower than the newest one: every release becomes the latest.
`.github/workflows/release.yml` then checks the tag, runs CI on its commit on Linux and macOS, and builds the four
binaries. Nothing is published before an approval in the `release` environment:

1. **`publish`** waits for the approval, then makes the GitHub release with the binaries and their checksums.
2. **`latest`** waits for the approval, then signs `latest.json` and pushes it to the site `briefy.sh` serves. This is
   the step that makes the release the one installs and updates take.
3. **`npm`** runs after `publish`, where the repository has an `NPM_TOKEN`.

GitHub asks for the approval once for each job that names the environment, so a release is two approvals.

## Going back from a bad release

Make an older release the newest again. Start the release workflow by hand, on the tag of a release that has this
workflow, and name the older release:

```sh
gh workflow run release.yml --ref v0.4.1 -f version=v0.4.0
```

`--ref` must be a `v*` tag: the `release` environment admits nothing else. Only `latest` runs, behind the same
approval. It checks that `version` is a final release's tag whose commit is on `main` (`scripts/release-back.sh`),
then signs a `latest.json` that names that release's own files, and puts the install script that release shipped
back on the site. Nothing is built or uploaded again. Where npm is in use, `latest` there is moved to the older
version too.

What this does and does not do:

- A new install gets the older release, and no installed copy updates to the bad one, from the moment the site is
  pushed. Installed copies ask once an hour.
- A copy that already took the bad release stays on it. A copy only takes a higher version, so those copies leave
  with the next release. After going back, fix the problem and release a higher version.
- The bad release stays on GitHub's releases page. Mark it there by hand if it should not be downloaded.

By hand, with the release key on this machine, it is the same two scripts:

```sh
scripts/release-back.sh v0.4.0 && scripts/publish-latest.sh v0.4.0 ../briefydev.github.io
git -C ../briefydev.github.io push
git checkout HEAD -- scripts/install.sh
```
