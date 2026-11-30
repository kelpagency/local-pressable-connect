# Pressable Connect for LocalWP

Pressable Connect is an add-on for [Local (LocalWP)](https://localwp.com/) version 10 or newer for moving a WordPress site's `wp-content` files, database, or both between LocalWP and [Pressable](https://pressable.com/). It maps each LocalWP site to a Pressable site and uses Pressable's API plus SSH/SFTP for transfers.

This is independent software and is not affiliated with Pressable, WP Engine, or LocalWP.

[Download the latest release](https://github.com/kelpagency/local-pressable-connect/releases/latest) · [Report an issue](https://github.com/kelpagency/local-pressable-connect/issues)

<img
  loading="eager"
  src="docs/images/pressable-connect-localwp.png"
  srcset="docs/images/pressable-connect-localwp.png 2818w"
  sizes="(max-width: 767px) 100vw, 896px"
  width="2818"
  height="1968"
  alt="Pressable Connect in LocalWP showing the saved Pressable site connection, files and database options, and push and pull buttons.">

Map your LocalWP site to a Pressable site, save its SSH/SFTP connection, and choose files, database, or both before pushing or pulling.

## Requirements

- LocalWP 10 or newer
- A Pressable API application with **Sites Read** and **FTP Read** scopes
- An SSH private key whose public key is registered in your Pressable account (existing per-site password connections also work)
- A LocalWP WordPress site that LocalWP can start (database transfers start a stopped site automatically)

Create API credentials in MyPressable under **User Settings → API Applications**. Find SSH/SFTP users and credentials under the Pressable site's **Collaborators** tab.

## Helpful links

- [Download LocalWP](https://localwp.com/)
- [LocalWP help documentation](https://localwp.com/help-docs/)
- [Pressable WordPress hosting](https://pressable.com/)
- [Pressable knowledge base](https://pressable.com/knowledgebase/)

## Install a release

1. Open [GitHub Releases](https://github.com/kelpagency/local-pressable-connect/releases/latest) and download the `local-pressable-connect-*.tgz` file under **Assets**. The automatically generated source ZIP and TAR files are not installable add-ons.
2. In LocalWP, open **Add-ons → Installed**, choose **Install from disk**, and select the archive. Do not extract it.
3. Enable **Pressable Connect** and restart LocalWP if prompted.
4. Open a LocalWP site and choose **Tools → Pressable Connect**.

Connect the Pressable API once, then configure a shared SSH key:

1. Add your public key in **MyPressable → Settings → SSH Keys**. If you do not have a key yet, follow [Pressable’s SSH key setup instructions](https://pressable.com/knowledgebase/connect-to-ssh-on-pressable/).
2. In the add-on’s **Shared SSH key** section, enter the matching **private** key’s local file path (for example, `~/.ssh/id_ed25519`) and its passphrase if needed. Choose **Save shared key**. The private key file stays on your computer; its path and optional passphrase are saved in Local’s encrypted storage.
3. For each Local site, choose its Pressable counterpart. The add-on checks the available SSH usernames with the shared key and automatically saves the working connection. No per-site password or separate save step is needed.
4. Choose files, database, or both, then **Pull from Pressable** or **Push to Pressable**. Each transfer asks for confirmation.

API credentials and the SSH key configuration are shared across all Local sites. The account setup section appears on each site for convenience, with saved API credentials and key settings collapsed. After replacing a key, use **Reconnect selected site** to verify the selected site’s username. Other previously linked sites may also need reconnecting if Pressable assigns the new key different usernames.

Pressable’s documented FTP user response does not identify the associated key. The add-on tries each listed username until the selected key authenticates, using a harmless `true` command. Network errors stop discovery; a failed discovery leaves the previously saved pairing intact. Newly added keys may take time to become available.

Existing saved password connections continue to work. Without a shared key configured, the original per-site username/password setup remains available. Selecting a site after configuring a shared key switches that Local site to key authentication.

The add-on is configured in a site's Tools panel. Its Installed Add-ons card has no marketplace detail link because this independently distributed add-on has no LocalWP marketplace listing.

## Develop and package

Edit the TypeScript and JSX source files in `src/`. The TypeScript compiler generates the runnable JavaScript and source maps in `lib/`. Run:

```bash
npm ci --legacy-peer-deps
npm run typecheck
npm run build
npm run check
node tests/shared-key.cjs
node tests/database-compatibility.cjs
node tests/local-database-pull.cjs
```

For a local macOS development install, link this checkout into LocalWP's add-ons directory:

```bash
mkdir -p "$HOME/Library/Application Support/Local/addons"
ln -s "$PWD" "$HOME/Library/Application Support/Local/addons/local-pressable-connect"
```

Enable the add-on in LocalWP and restart LocalWP. Use `npm run watch` to rebuild source changes during development. To make an installable archive, run `npm pack` after installing dependencies; its prepare step builds the source. The archive is named from the package name and version in `package.json`. Do not commit `node_modules/` or `.tgz` archives; the package bundles its required runtime dependencies when packed.

## Changes in 0.1.12

- Configure one shared SSH private key for all LocalWP sites, with optional passphrase support.
- Automatically find and save the Pressable SSH username that works with your key when selecting a site.
- Reconnect a selected site after replacing the shared key; existing password connections continue to work.
- Keep saved API and key settings collapsed for a simpler setup panel.
- Include updated installation documentation and release packaging fixes.

## Changes in 0.1.11

- SSH/SFTP authentication failures explain which credentials to use, and IPC errors omit the internal wrapper.
- Switching the Pressable site or SSH/SFTP user clears the previous password.
- The Pressable site picker keeps alphabetical sorting.

## Transfer behavior

- Files transfer only `wp-content`; WordPress core and `wp-config.php` are not overwritten.
- Pulls adapt unsupported generic MariaDB UCA 14 case/accent-insensitive collations to a supported Unicode collation before importing into Local. This may change text sorting or comparison behavior; stored content is left unchanged.
- A failed database import can leave a partial local database. Correct the error and repeat a database-only pull before using the local copy.
- Database transfers run serialized-safe `wp search-replace` through WP-CLI and skip the `guid` column.
- Shared SSH key paths, optional passphrases, API credentials, and site mappings use LocalWP's encrypted user-data storage.
- Transfer archives, SQL exports, and extraction logs are removed locally and from Pressable after success or failure. Stale transfer files are also cleared when the add-on opens and before the next transfer.
- Version 0.1 transfers the full `wp-content` directory; it does not implement incremental MagicSync.

## Compatibility and limitations

Development and transfer checks have been performed on macOS with LocalWP 10. Windows and Linux have not been verified. This is an early 0.1 release.

Transfers replace the selected data; they do not merge databases, synchronize individual changes, or create backups automatically. A files push overlays the destination files and excludes host-managed files and caches. It is not an exact mirror that deletes every destination-only file.

## Safety

Create an on-demand Pressable backup before pushing to a production site. Test transfers with a staging site first.

## Releases

Maintainers publish version tags such as `v0.1.11`. The GitHub Actions release workflow checks that the tag matches `package.json`, installs locked dependencies, validates and builds the source, and attaches an installable `.tgz` plus SHA-256 checksum to the GitHub Release.

## License

MIT. See [LICENSE](LICENSE).
