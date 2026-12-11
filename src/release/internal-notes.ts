import { channelOf, type Platform, type ReleaseKitConfig } from '../config/schema.js'
import type { ReleaseKitContext } from '../context.js'
import { fail } from '../exec/run.js'
import { assertNotesWithinLimit } from '../notes/limits.js'
import { notesFilePath, readNotesFile } from '../notes/paths.js'
import { readAppVersion } from '../project/version.js'
import { checkBetaNotesAccess, setBetaNotes } from '../stores/apple/beta-notes.js'
import { createAppleClient, createGoogleClient } from '../stores/credentials.js'
import { checkInternalNotesAccess, setInternalNotes } from '../stores/google/internal-notes.js'
import { assertChannelOptIn } from './gate.js'

interface Options {
	channel: string
	platform: Platform
	version?: string
	buildNumber?: string
	confirmVersion?: string
	preflight?: boolean
}

export async function internalNotes(ctx: ReleaseKitContext, config: ReleaseKitConfig, opts: Options) {
	const channel = channelOf(config, opts.channel)
	if (!channel.store || !config.platforms.includes(opts.platform)) fail('Canal não habilitado para a loja e plataforma solicitadas.')
	assertChannelOptIn(ctx, config, channel, opts)
	const version = readAppVersion(ctx.appDir, config)
	if (!opts.version || !/^\d+\.\d+\.\d+$/.test(opts.version) || opts.version !== version) {
		fail('--version deve corresponder exatamente à versão X.Y.Z deste checkout.')
	}
	if (opts.preflight ? opts.buildNumber !== undefined : !opts.buildNumber || !/^[1-9]\d*$/.test(opts.buildNumber)) {
		fail('Use --preflight sem build, ou informe --build-number com o número exato do build.')
	}
	const isIos = opts.platform === 'ios'
	const target = isIos ? 'ios' : 'play'
	const destination = isIos ? 'TestFlight' : 'Play Internal'
	const file = notesFilePath(ctx.appDir, config.notesDir, version, 'pt-BR', target)
	const text = readNotesFile(file)
	assertNotesWithinLimit(text, target, 'pt-BR')
	if (isIos && (!channel.ios?.bundleId || !channel.ios.ascAppId)) fail('Configure o bundle e ascAppId do TestFlight.')
	if (!isIos && (!channel.android?.package || channel.android.testTrack !== 'internal')) fail('O canal deve usar a faixa Play literal internal.')
	const result = { destination, version, buildNumber: opts.buildNumber, locale: 'pt-BR' }
	if (ctx.dryRun) {
		ctx.log.info('Simulação offline: nenhuma credencial ou loja foi consultada.')
		return { ...result, status: 'dry-run' }
	}

	let changed = false
	if (isIos) {
		const { ascAppId: appId, bundleId } = channel.ios!
		const client = createAppleClient(ctx.env)
		try {
			await checkBetaNotesAccess(client, appId!, bundleId)
			if (!opts.preflight) changed = await setBetaNotes(client, { appId: appId!, version, buildNumber: opts.buildNumber!, text })
		} finally {
			client.cleanup()
		}
	} else {
		const packageName = channel.android!.package
		const client = createGoogleClient(ctx.env)
		try {
			if (opts.preflight) await checkInternalNotesAccess(client, packageName)
			else changed = await setInternalNotes(client, { packageName, buildNumber: opts.buildNumber!, text })
		} finally {
			client.cleanup()
		}
	}
	const status = opts.preflight ? 'read-access-confirmed' : changed ? 'updated' : 'unchanged'
	ctx.log.info(destination + ': ' + status + ' (notas pt-BR; nenhuma promoção).')
	return { ...result, status }
}
