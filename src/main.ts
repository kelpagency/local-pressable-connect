import * as Local from '@getflywheel/local';
import * as LocalMain from '@getflywheel/local/main';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs-extra';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { Client as SSHClient, utils as sshUtils } from 'ssh2';
import SftpClient from 'ssh2-sftp-client';
import { prepareLocalDatabase } from './databaseCompatibility';

const execFileAsync = promisify(execFile);
const SETTINGS_KEY = 'pressable-connect';
const API_ROOT = 'https://my.pressable.com/v1';
const AUTH_URL = 'https://my.pressable.com/auth/token';
const PRESSABLE_FILE_EXCLUDES = [
	'wp-content/advanced-cache.php',
	'wp-content/object-cache.php',
	'wp-content/cache',
	'wp-content/mysql.sql',
	'wp-content/drop-ins',
	'wp-content/mu-plugins/mu-plugin.php',
	'wp-content/mu-plugins/wpengine-common',
	'wp-content/mu-plugins/wp-cache-memcached',
	'wp-content/mu-plugins/wpe-cache-plugin',
	'wp-content/mu-plugins/wpe-devkit.php',
	'wp-content/mu-plugins/wpe-update-source-selector.php',
	'wp-content/mu-plugins/wpe-update-source-selector',
	'wp-content/mu-plugins/wpe-wp-sign-on-plugin.php',
	'wp-content/mu-plugins/wpe-wp-sign-on-plugin',
	'wp-content/mu-plugins/wpengine-security-auditor.php',
	'wp-content/mu-plugins/slt-force-strong-passwords.php',
	'wp-content/mu-plugins/force-strong-passwords',
	'wp-content/mu-plugins/local-by-flywheel-demo-urls.php',
	'wp-content/mu-plugins/local-by-flywheel-live-link-helper.php',
	'wp-content/mu-plugins/pressable*',
	'wp-content/mu-plugins/wpcomsh*',
	'wp-content/plugins/pressable*',
	'._*',
	'.DS_Store',
];

type Credentials = {clientId: string; clientSecret: string};
type Mapping = {remoteSiteId: number; remoteUrl: string; sshUsername: string; sshPassword?: string; authMode?: 'key'|'password'};
type SshKey = {path: string; passphrase?: string};
type Settings = {sshKey?: SshKey; credentials?: Credentials; mappings?: Record<string, Mapping>};
type ApiResponse = {access_token?: string; data?: unknown; errors?: string[]; message?: string};

function requestJson (urlString: string, options: https.RequestOptions, body?: string): Promise<ApiResponse> {
	return new Promise((resolve, reject) => {
		const req = https.request(urlString, options, (res) => {
			let raw = '';
			res.setEncoding('utf8');
			res.on('data', (chunk) => raw += chunk);
			res.on('end', () => {
				let parsed: ApiResponse = {};
				try {
					parsed = raw ? JSON.parse(raw) : null;
				} catch (_) { /* handled below */ }
				if ((res.statusCode || 500) >= 400) {
					reject(new Error(parsed?.errors?.join(', ') || parsed?.message || `Pressable returned HTTP ${res.statusCode}`));
					return;
				}
				resolve(parsed);
			});
		});
		req.on('error', reject);
		if (body) {
			req.write(body);
		}
		req.end();
	});
}

async function accessToken (credentials: Credentials): Promise<string> {
	const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: credentials.clientId, client_secret: credentials.clientSecret }).toString();
	const response = await requestJson(AUTH_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, body);
	if (!response?.access_token) {
		throw new Error('Pressable did not return an access token.');
	}
	return response.access_token;
}

async function api (credentials: Credentials, endpoint: string): Promise<ApiResponse> {
	const token = await accessToken(credentials);
	return requestJson(`${API_ROOT}${endpoint}`, { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
}

function sshExec (mapping: Mapping, command: string, authentication = {password: mapping.sshPassword} as Record<string, unknown>): Promise<string> {
	return new Promise((resolve, reject) => {
		const client = new SSHClient();
		let output = '';
		client.on('ready', () => client.exec(command, (error, stream) => {
			if (error) {
				client.end(); reject(error); return;
			}
			stream.on('data', (data: Buffer) => output += data.toString());
			stream.stderr.on('data', (data: Buffer) => output += data.toString());
			stream.on('close', (code: number) => {
				client.end();
				code === 0 ? resolve(output) : reject(new Error(output || `Remote command failed with exit code ${code}.`));
			});
		})).on('error', reject).connect({ host: 'ssh.pressable.com', port: 22, username: mapping.sshUsername, ...authentication, readyTimeout: 30000 });
	});
}

function quote (value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

function remoteTempCleanupCommand(siteId: string): string {
    return `find /tmp -maxdepth 1 -type f \\( -name ${quote(`${siteId}-*.tar.gz`)} -o -name ${quote(`${siteId}-*.sql`)} -o -name ${quote(`${siteId}-*.tar.log`)} \\) -delete`;
}
function remoteExtractCommand(stamp: string): string {
    const archive = `/tmp/${stamp}.tar.gz`;
    const log = `/tmp/${stamp}.tar.log`;
    const allowedErrors = '^(tar: wp-content(/(plugins|themes))?: Cannot change mode to [rwxStTs-]+: Operation not permitted|tar: Exiting with failure status due to previous errors)$';
    return `{ tar --extract --gzip --file=${quote(archive)} --directory=/htdocs --no-overwrite-dir --no-same-owner --no-same-permissions --warning=no-unknown-keyword 2>${quote(log)}; tar_status=$?; if [ "$tar_status" -eq 0 ]; then rm -f ${quote(log)}; true; elif [ -s ${quote(log)} ] && ! grep -Evq ${quote(allowedErrors)} ${quote(log)}; then rm -f ${quote(log)}; true; else cat ${quote(log)} >&2; rm -f ${quote(log)}; false; fi; }`;
}
async function cleanupLocalTempDirectories (): Promise<void> {
	const tempRoot = os.tmpdir();
	for (const name of await fs.readdir(tempRoot)) {
		if (name.startsWith('pressable-connect-')) {
			await fs.remove(path.join(tempRoot, name));
		}
	}
}

function expandHomePath (value: string): string {
	if (value === '~') {
		return os.homedir();
	}
	if (value.startsWith('~/') || value.startsWith('~\\')) {
		return path.join(os.homedir(), value.slice(2));
	}
	return value;
}

async function findBrokenSymlinkExcludes (wpContentPath: string): Promise<string[]> {
	const excludes: string[] = [];
	for (const directory of ['plugins', 'mu-plugins', 'themes']) {
		const directoryPath = path.join(wpContentPath, directory);
		if (!await fs.pathExists(directoryPath)) {
			continue;
		}
		for (const name of await fs.readdir(directoryPath)) {
			const itemPath = path.join(directoryPath, name);
			try {
				if ((await fs.lstat(itemPath)).isSymbolicLink() && !await fs.pathExists(itemPath)) {
					excludes.push(`wp-content/${directory}/${name}`);
				}
			} catch (_) { /* item disappeared while preparing the archive */ }
		}
	}
	return excludes;
}

export default function (): void {
	const { siteData, siteDatabase, importSQLFile, siteProcessManager, wpCli, localLogger } = LocalMain.getServiceContainer().cradle;
	const logger = localLogger.child({ thread: 'main', addon: 'pressable-connect' });
	const load = (): Settings => LocalMain.UserData.get({ name: SETTINGS_KEY, defaults: { mappings: {} }, persistDefaults: true, persistDefaultsEncrypted: true });
	const save = (settings: Settings) => LocalMain.UserData.set({ name: SETTINGS_KEY, data: settings, encrypted: true });
	const keyAuthentication = async (key: SshKey) => {
		const privateKey = await fs.readFile(expandHomePath(key.path));
		const parsed = sshUtils.parseKey(privateKey, key.passphrase);
		if (parsed instanceof Error || !parsed.isPrivateKey()) throw new Error('Could not unlock this SSH private key. Check the file and passphrase.');
		return {privateKey, passphrase: key.passphrase};
	};
	const authenticationFor = async (mapping: Mapping, settings = load()) => {
		if (mapping.authMode !== 'key') return {password: mapping.sshPassword};
		if (!settings.sshKey) throw new Error('Configure your shared SSH key first.');
		return keyAuthentication(settings.sshKey);
	};
	const progress = (siteId: string, message: string) => LocalMain.sendIPCEvent('pressable-connect-progress', siteId, message);
	const localStartupCleanup = cleanupLocalTempDirectories()
		.catch((error) => logger.warn('Could not complete Pressable Connect local startup cleanup.', error));
	let remoteStartupCleanup: Promise<void> | null = null;
	const cleanupSavedRemoteTempFiles = (settings: Settings): Promise<void> => {
		if (remoteStartupCleanup) {
			return remoteStartupCleanup;
		}
		remoteStartupCleanup = (async () => {
			for (const [siteId, mapping] of Object.entries(settings.mappings || {})) {
				try {
					await sshExec(mapping, remoteTempCleanupCommand(siteId), await authenticationFor(mapping));
				} catch (error) {
					logger.warn(`Could not clean stale Pressable Connect files for Local site ${siteId}.`, error);
				}
			}
		})();
		return remoteStartupCleanup;
	};

	LocalMain.addIpcAsyncListener('pressable-connect-settings', async () => {
		await localStartupCleanup;
		const settings = load();
		cleanupSavedRemoteTempFiles(settings).catch((error) => logger.warn('Could not complete Pressable Connect remote startup cleanup.', error));
		return { clientId: settings.credentials?.clientId || '', hasClientSecret: Boolean(settings.credentials?.clientSecret), sshKeyPath: settings.sshKey?.path || '', hasSshKey: Boolean(settings.sshKey) };
	});
	LocalMain.addIpcAsyncListener('pressable-connect-save-credentials', async (credentials: Credentials) => {
		await accessToken(credentials);
		const settings = load(); settings.credentials = credentials; save(settings); return true;
	});
	LocalMain.addIpcAsyncListener('pressable-connect-save-key', async (key: SshKey) => {
		const normalized = {path: key.path.trim(), passphrase: key.passphrase || ''};
		await keyAuthentication(normalized);
		const settings = load(); settings.sshKey = normalized; save(settings); return true;
	});
	LocalMain.addIpcAsyncListener('pressable-connect-link-site', async (siteId: string, remoteSiteId: number) => {
		const settings = load();
		if (!settings.credentials || !settings.sshKey) throw new Error('Connect the API and configure your shared SSH key first.');
		if (!siteData.getSite(siteId)) throw new Error('Local site not found.');
		const sites = (await api(settings.credentials, '/sites')).data as Array<{id: number; url: string}>;
		const remote = sites.find((item) => Number(item.id) === Number(remoteSiteId));
		if (!remote) throw new Error('This Pressable site is no longer available. Refresh the site list.');
		const users = (await api(settings.credentials, `/sites/${remoteSiteId}/ftp`)).data as Array<{username: string}>;
		const authentication = await keyAuthentication(settings.sshKey);
		// Pressable does not document a key identifier in its FTP response. Verify
		// which site username accepts the shared key without changing remote data.
		for (const user of users) {
			const mapping: Mapping = {remoteSiteId: remote.id, remoteUrl: remote.url, sshUsername: user.username, authMode: 'key'};
			try { await sshExec(mapping, 'true', authentication); }
			catch (error) {
				if (/all configured authentication methods failed|authentication failed|permission denied/i.test(String(error))) continue;
				throw error;
			}
			const latest = load();
			if (JSON.stringify(latest.sshKey) !== JSON.stringify(settings.sshKey) || JSON.stringify(latest.credentials) !== JSON.stringify(settings.credentials)) throw new Error('Account settings changed. Select the site again.');
			latest.mappings = latest.mappings || {}; latest.mappings[siteId] = mapping; save(latest);
			return mapping;
		}
		throw new Error('No SSH user on this site accepted your shared key. Add its public key in MyPressable → Settings → SSH Keys and wait for provisioning, then select the site again.');
	});
	LocalMain.addIpcAsyncListener('pressable-connect-sites', async () => {
		const credentials = load().credentials;
		if (!credentials) {
			throw new Error('Add your Pressable API credentials first.');
		}
		return (await api(credentials, '/sites')).data;
	});
	LocalMain.addIpcAsyncListener('pressable-connect-mapping', async (siteId: string) => load().mappings?.[siteId] || null);
	LocalMain.addIpcAsyncListener('pressable-connect-save-mapping', async (siteId: string, mapping: Mapping) => {
		const settings = load(); settings.mappings = settings.mappings || {}; settings.mappings[siteId] = mapping; save(settings); return true;
	});
	LocalMain.addIpcAsyncListener('pressable-connect-sftp-users', async (remoteSiteId: number) => {
		const credentials = load().credentials;
		if (!credentials) {
			throw new Error('Add your Pressable API credentials first.');
		}
		return (await api(credentials, `/sites/${remoteSiteId}/ftp`)).data;
	});

	LocalMain.addIpcAsyncListener('pressable-connect-transfer', async (siteId: string, direction: 'push'|'pull', includeFiles: boolean, includeDatabase: boolean) => {
		await localStartupCleanup;
		await cleanupSavedRemoteTempFiles(load());
		const siteRecord = siteData.getSite(siteId);
		const site = siteRecord ? new Local.Site(siteRecord as Local.SiteJSON) : null;
		const mapping = load().mappings?.[siteId];
		if (!site || !mapping) {
			throw new Error('Connect this Local site to a Pressable site first.');
		}
		if (!includeFiles && !includeDatabase) {
			throw new Error('Choose files, database, or both.');
		}
		const sitePath = expandHomePath(site.path);
		const publicPath = expandHomePath(site.paths?.webRoot || path.join(sitePath, 'app', 'public'));
		const wpContentPath = path.join(publicPath, 'wp-content');
		if (!await fs.pathExists(wpContentPath)) {
			throw new Error(`Could not find this Local site's wp-content directory at ${wpContentPath}.`);
		}
		if (includeDatabase) {
			if (siteProcessManager.getSiteStatus(site) === 'halted') {
				progress(siteId, 'Starting Local site…');
				await siteProcessManager.start(site);
			}
			progress(siteId, 'Waiting for local database…');
			if (!await siteDatabase.waitForDB(site)) {
				throw new Error(`Could not start the database for ${site.name}. Start the site in Local and try again.`);
			}
		}
		const authentication = await authenticationFor(mapping);
		const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'pressable-connect-'));
		const stamp = `${siteId}-${Date.now()}`;
		const archive = path.join(temp, `${stamp}.tar.gz`);
		const database = path.join(temp, `${stamp}.sql`);
		const remoteDomain = mapping.remoteUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
		const sftp = new SftpClient();
		try {
			progress(siteId, `Preparing ${direction}…`);
			await sshExec(mapping, remoteTempCleanupCommand(siteId), await authenticationFor(mapping));
			await sftp.connect({ host: 'sftp.pressable.com', port: 22, username: mapping.sshUsername, ...authentication, readyTimeout: 30000 });
			if (direction === 'push') {
				if (includeFiles) {
					progress(siteId, 'Packing wp-content…');
					const brokenSymlinkExcludes = await findBrokenSymlinkExcludes(wpContentPath);
					const excludeArgs = [...PRESSABLE_FILE_EXCLUDES, ...brokenSymlinkExcludes].map((exclude) => `--exclude=${exclude}`);
					await execFileAsync('tar', ['--no-xattrs', '-czf', archive, '-C', publicPath, ...excludeArgs, 'wp-content'], {
						env: { ...process.env, COPYFILE_DISABLE: '1' },
					});
					progress(siteId, 'Uploading wp-content…'); await sftp.fastPut(archive, `/tmp/${stamp}.tar.gz`);
				}
				if (includeDatabase) {
					progress(siteId, 'Exporting local database…'); await siteDatabase.dump(site, database);
					progress(siteId, 'Uploading database…'); await sftp.fastPut(database, `/tmp/${stamp}.sql`);
				}
				await sftp.end();
				progress(siteId, 'Installing on Pressable…');
				const commands: string[] = ['cd /htdocs'];
				if (includeFiles) {
					commands.push(remoteExtractCommand(stamp));
				}
				if (includeDatabase) {
					commands.push(`wp db import ${quote(`/tmp/${stamp}.sql`)}`, `wp search-replace ${quote(site.domain)} ${quote(remoteDomain)} --all-tables --skip-columns=guid`);
				}
				commands.push('wp cache flush');
				const cleanup = `rm -f ${quote(`/tmp/${stamp}.tar.gz`)} ${quote(`/tmp/${stamp}.sql`)}`;
				await sshExec(mapping, `${commands.join(' && ')}; status=$?; ${cleanup}; exit $status`, authentication);
			} else {
				progress(siteId, 'Preparing archive on Pressable…');
				const commands: string[] = ['cd /htdocs'];
				if (includeFiles) {
					commands.push(`tar -czf ${quote(`/tmp/${stamp}.tar.gz`)} wp-content`);
				}
				if (includeDatabase) {
					commands.push(`wp db export ${quote(`/tmp/${stamp}.sql`)} --add-drop-table`);
				}
				await sshExec(mapping, commands.join(' && '), authentication);
				if (includeFiles) {
					progress(siteId, 'Downloading wp-content…'); await sftp.fastGet(`/tmp/${stamp}.tar.gz`, archive);
				}
				if (includeDatabase) {
					progress(siteId, 'Downloading database…'); await sftp.fastGet(`/tmp/${stamp}.sql`, database);
				}
				await sftp.end();
				if (includeFiles) {
					progress(siteId, 'Installing wp-content locally…'); await execFileAsync('tar', ['-xzf', archive, '-C', publicPath]);
				}
				if (includeDatabase) {
					progress(siteId, 'Checking local database compatibility…');
					const supported = await wpCli.run(site, ['db', 'query', 'SHOW COLLATION', '--skip-column-names'], {skipPlugins: true, skipThemes: true});
					if (!supported?.trim()) throw new Error('Could not read the local database collations. The database import was not started.');
					const compatibleDatabase = path.join(temp, `${stamp}-compatible.sql`);
					const converted = await prepareLocalDatabase(database, compatibleDatabase, supported);
					if (converted) logger.info(`Converted ${converted} MariaDB collation declarations for Local compatibility.`);
					progress(siteId, 'Importing local database…');
					try { await importSQLFile(site, compatibleDatabase); }
					catch (error) {
						throw new Error(`Database import did not finish. The local database may be incomplete${includeFiles ? ', although wp-content files were installed' : ''}. Site URL replacement was not run. Fix the import error and pull the database again. ${error instanceof Error ? error.message : String(error)}`);
					}
					await wpCli.run(site, ['search-replace', remoteDomain, site.domain, '--all-tables', '--skip-columns=guid']);
				}
				await sshExec(mapping, `rm -f ${quote(`/tmp/${stamp}.tar.gz`)} ${quote(`/tmp/${stamp}.sql`)}`, authentication);
			}
			progress(siteId, `${direction === 'push' ? 'Push' : 'Pull'} complete.`);
			logger.info(`${direction} completed for Local site ${siteId} and Pressable site ${mapping.remoteSiteId}.`);
			return true;
		} finally {
			try {
				await sftp.end();
			} catch (_) { /* already closed */ }
			try {
				await sshExec(mapping, remoteTempCleanupCommand(siteId), await authenticationFor(mapping));
			} catch (error) {
				logger.warn(`Could not clean remote Pressable Connect files for Local site ${siteId}.`, error);
			}
			if (site.mysql?.database) {
				await fs.remove(path.join(site.paths.sql, `${site.mysql.database}.sql.tmp`));
			}
			await fs.remove(temp);
		}
	});
}
