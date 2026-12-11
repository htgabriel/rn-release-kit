import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseCliArgs } from '../src/cli/parse.js'
import { releaseKitConfigSchema } from '../src/config/schema.js'
import { writeNotesFile } from '../src/notes/paths.js'
import { internalNotes } from '../src/release/internal-notes.js'
import { checkBetaNotesAccess, setBetaNotes } from '../src/stores/apple/beta-notes.js'
import { checkInternalNotesAccess, setInternalNotes } from '../src/stores/google/internal-notes.js'
import { createTmpRepo } from './helpers/tmp-repo.js'

const appleInput = { appId: '27', version: '1.0.0', buildNumber: '192', text: 'Novidades' }
const build = { id: 'B', type: 'builds', attributes: { processingState: 'VALID', expired: false, version: '192' } }
const locale = { id: 'L', type: 'betaBuildLocalizations', attributes: { locale: 'pt-BR', whatsNew: 'Antigas' } }
const prerelease = { data: { type: 'preReleaseVersions', attributes: { version: '1.0.0', platform: 'IOS' } } }
const apple = (data: unknown[], locales: unknown[], version = prerelease) => ({
	get: vi.fn().mockResolvedValueOnce({ data }).mockResolvedValueOnce(version).mockResolvedValueOnce({ data: locales }),
	patch: vi.fn(), post: vi.fn(),
})

describe('TestFlight somente no build exato', () => {
	it('preflight estritamente GET; confere conta e escopo de leitura', async () => {
		const client = apple([], [])
		client.get.mockReset().mockResolvedValueOnce({ data: { type: 'apps', id: '27', attributes: { bundleId: 'org.exemplo.app' } } })
			.mockResolvedValueOnce({ data: [] })
		await checkBetaNotesAccess(client, '27', 'org.exemplo.app')
		expect(client.get).toHaveBeenCalledTimes(2)
		expect(client.patch).not.toHaveBeenCalled()
		expect(client.post).not.toHaveBeenCalled()
	})
	it('filtra por app, plataforma iOS, versão e número; altera só whatsNew do beta', async () => {
		const client = apple([build], [locale])
		expect(await setBetaNotes(client, appleInput)).toBe(true)
		const url = new URL(client.get.mock.calls[0]![0], 'https://apple.example')
		expect(Object.fromEntries(url.searchParams)).toMatchObject({
			'filter[app]': '27', 'filter[version]': '192',
			'filter[preReleaseVersion.version]': '1.0.0', 'filter[preReleaseVersion.platform]': 'IOS',
		})
		expect(client.patch.mock.calls).toEqual([['/betaBuildLocalizations/L', {
			data: { id: 'L', type: 'betaBuildLocalizations', attributes: { whatsNew: 'Novidades' } },
		}]])
		expect(client.post).not.toHaveBeenCalled()
	})
	it('cria apenas a localização pt-BR ligada ao build se faltar; idempotente se igual', async () => {
		const client = apple([build], [])
		expect(await setBetaNotes(client, appleInput)).toBe(true)
		expect(client.post.mock.calls).toEqual([['/betaBuildLocalizations', { data: {
			type: 'betaBuildLocalizations', attributes: { locale: 'pt-BR', whatsNew: 'Novidades' },
			relationships: { build: { data: { type: 'builds', id: 'B' } } },
		} }]])
		const same = apple([build], [{ ...locale, attributes: { ...locale.attributes, whatsNew: 'Novidades' } }])
		expect(await setBetaNotes(same, appleInput)).toBe(false)
		expect(same.patch).not.toHaveBeenCalled()
		expect(same.post).not.toHaveBeenCalled()
	})
	it('rejeita build ausente, ambíguo, com número incorreto, processando ou expirado', async () => {
		for (const rows of [[], [build, build], ...[
			{ version: '193' }, { processingState: 'PROCESSING' }, { expired: true },
		].map(patch => [{ ...build, attributes: { ...build.attributes, ...patch } }])]) {
			const client = apple(rows, [])
			await expect(setBetaNotes(client, appleInput)).rejects.toThrow('build iOS válido')
			expect(client.patch).not.toHaveBeenCalled()
			expect(client.post).not.toHaveBeenCalled()
		}
	})
	it('não confia só no filtro quando a versão devolvida pela Apple diverge', async () => {
		const client = apple([build], [locale], { data: { ...prerelease.data, attributes: { version: '1.0.1', platform: 'IOS' } } })
		await expect(setBetaNotes(client, appleInput)).rejects.toThrow('diverge')
		expect(client.patch).not.toHaveBeenCalled()
	})
	it('rejeita resultados paginados e localizações ambíguas', async () => {
		const paginated = apple([], [])
		paginated.get.mockReset().mockResolvedValueOnce({ data: [build], links: { next: 'next' } })
		await expect(setBetaNotes(paginated, appleInput)).rejects.toThrow('build iOS válido')
		const duplicate = apple([build], [locale, locale])
		await expect(setBetaNotes(duplicate, appleInput)).rejects.toThrow('ambígua')
		expect(duplicate.patch).not.toHaveBeenCalled()
	})
})

const googleInput = { packageName: 'org.exemplo.app', buildNumber: '158', text: 'Novidades' }
const appPath = '/applications/org.exemplo.app'
const edit = appPath + '/edits/EDIT'
const target = { name: 'Rótulo livre', status: 'completed', versionCodes: ['158'], inAppUpdatePriority: 5,
	releaseNotes: [{ language: 'en-US', text: 'Keep' }, { language: 'pt-BR', text: 'Antigas' }] }
const next = { name: 'Outro', status: 'draft', versionCodes: ['200'], userFraction: 0.2 }
const google = (track: string, releases: unknown[]) => ({
	get: vi.fn().mockResolvedValue({ track, releases }),
	post: vi.fn().mockResolvedValue({ id: 'EDIT' }),
	put: vi.fn(), delete: vi.fn().mockResolvedValue(undefined),
})

describe('Play Internal somente na entrada exclusiva da versão', () => {
	it('preflight somente leitura, não abre edit', async () => {
		const client = google('internal', [target])
		await checkInternalNotesAccess(client, googleInput.packageName)
		expect(client.get.mock.calls).toEqual([[appPath + '/tracks/internal/releases']])
		expect(client.post).not.toHaveBeenCalled()
	})
	it('preserva demais locales, estado, códigos, campos e ordem; valida edit antes do commit protegido', async () => {
		const client = google('internal', [target, next])
		expect(await setInternalNotes(client, googleInput)).toBe(true)
		expect(client.put.mock.calls).toEqual([[edit + '/tracks/internal', {
			track: 'internal', releases: [{ ...target, releaseNotes: [
				{ language: 'en-US', text: 'Keep' }, { language: 'pt-BR', text: 'Novidades' },
			] }, next],
		}]])
		expect(client.post.mock.calls).toEqual([[appPath + '/edits'], [edit + ':validate'], [
			edit + ':commit?changesNotSentForReview=true&changesInReviewBehavior=ERROR_IF_IN_REVIEW',
		]])
		expect(client.put.mock.invocationCallOrder[0]).toBeLessThan(client.post.mock.invocationCallOrder[1]!)
		expect(client.delete).not.toHaveBeenCalled()
	})
	it('falha fechada para faixa errada, ausência, ambiguidade, grupo de códigos ou draft', async () => {
		for (const [track, releases] of [
			['production', [target]], ['internal', []], ['internal', [target, target]],
			['internal', [{ ...target, versionCodes: ['158', '159'] }]], ['internal', [{ ...target, status: 'draft' }]],
		] as const) {
			const client = google(track, [...releases])
			await expect(setInternalNotes(client, googleInput)).rejects.toThrow()
			expect(client.put).not.toHaveBeenCalled()
			expect(client.post.mock.calls).toEqual([[appPath + '/edits']])
			expect(client.delete.mock.calls).toEqual([[edit]])
		}
	})
	it('idempotente sem put/commit; erro no validate descarta o edit sem commit', async () => {
		const same = google('internal', [target])
		expect(await setInternalNotes(same, { ...googleInput, text: 'Antigas' })).toBe(false)
		expect(same.put).not.toHaveBeenCalled()
		expect(same.post.mock.calls).toEqual([[appPath + '/edits']])
		const rejected = google('internal', [target])
		rejected.post.mockResolvedValueOnce({ id: 'EDIT' }).mockRejectedValueOnce(new Error('validate falhou'))
		await expect(setInternalNotes(rejected, googleInput)).rejects.toThrow('validate falhou')
		expect(rejected.post.mock.calls).toEqual([[appPath + '/edits'], [edit + ':validate']])
		expect(rejected.delete.mock.calls).toEqual([[edit]])
	})
	it('commit recusado não repete sem a proteção de revisão', async () => {
		const client = google('internal', [target])
		client.post.mockResolvedValueOnce({ id: 'EDIT' }).mockResolvedValueOnce({ id: 'EDIT' })
			.mockRejectedValueOnce(new Error('CHANGES_ALREADY_IN_REVIEW'))
		await expect(setInternalNotes(client, googleInput)).rejects.toThrow('CHANGES_ALREADY_IN_REVIEW')
		expect(client.post).toHaveBeenCalledTimes(3)
		expect(client.delete).toHaveBeenCalledWith(edit)
	})
})

it('CLI e plano offline exigem versão exata, arquivo existente, faixa internal e confirmação protegida', async () => {
	const repo = createTmpRepo()
	try {
		const config = releaseKitConfigSchema.parse({ platforms: ['android', 'ios'], channels: { production: {
			protected: true, store: true, buildProfile: 'production', submitProfile: 'production',
			ios: { bundleId: 'org.exemplo.app', ascAppId: '27' },
			android: { package: 'org.exemplo.app', testTrack: 'internal' },
		} } })
		const path = join(repo.dir, config.notesDir, '1.0.0', 'pt-BR.play.txt')
		const parsed = parseCliArgs(['internal-notes', '--platform', 'android', '--version', '1.0.0', '--build-number', '158', '--dry-run'])
		expect(parsed.flags).toMatchObject({ buildNumber: '158', dryRun: true })
		const ctx = { ...repo.ctx, env: {}, dryRun: true }
		const opts = { channel: 'production', platform: 'android' as const, version: '1.0.0', confirmVersion: '1.0.0', buildNumber: '158' }
		await expect(internalNotes(ctx, config, opts)).rejects.toThrow('Notas não encontradas')
		writeNotesFile(path, 'Novidades')
		await expect(internalNotes(ctx, config, opts)).resolves.toMatchObject({ status: 'dry-run', destination: 'Play Internal' })
		await expect(internalNotes(ctx, config, { ...opts, buildNumber: undefined, preflight: true })).resolves.toMatchObject({ status: 'dry-run' })
		for (const patch of [{ confirmVersion: undefined }, { version: '1.0.1' }, { version: '../x' }, { buildNumber: undefined }, { preflight: true }]) {
			await expect(internalNotes(ctx, config, { ...opts, ...patch })).rejects.toThrow()
		}
		config.channels.production!.android!.testTrack = 'closed'
		await expect(internalNotes(ctx, config, opts)).rejects.toThrow('literal internal')
	} finally {
		repo.cleanup()
	}
})
