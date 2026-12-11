import { fail } from '../../exec/run.js'
import type { AppStoreConnectClient, JsonApiCollection, JsonApiDocument } from './client.js'

type Apple = Pick<AppStoreConnectClient, 'get' | 'patch' | 'post'>

export async function checkBetaNotesAccess(client: Apple, appId: string, bundleId: string): Promise<void> {
	const app = await client.get<JsonApiDocument<{ bundleId: string }>>('/apps/' + encodeURIComponent(appId))
	if (app.data?.type !== 'apps' || app.data.id !== appId || app.data.attributes.bundleId !== bundleId) {
		fail('O app do App Store Connect não corresponde ao bundle configurado.')
	}
	// Check the TestFlight read scope without relying on a build for the new version.
	await client.get('/builds?' + new URLSearchParams({ 'filter[app]': appId, limit: '1' }))
}

export async function setBetaNotes(
	client: Apple,
	input: { appId: string; version: string; buildNumber: string; text: string },
): Promise<boolean> {
	const query = new URLSearchParams({
		'filter[app]': input.appId,
		'filter[version]': input.buildNumber,
		'filter[preReleaseVersion.version]': input.version,
		'filter[preReleaseVersion.platform]': 'IOS',
		limit: '2',
	})
	const builds = await client.get<JsonApiCollection<{ version: string; processingState: string; expired: boolean }>>('/builds?' + query)
	const [build] = builds.data
	if (builds.links?.next || builds.data.length !== 1 || build?.type !== 'builds' || !build.id ||
		build.attributes.version !== input.buildNumber || build.attributes.processingState !== 'VALID' || build.attributes.expired !== false) {
		fail('Não encontrei um único build iOS válido e não expirado com a versão e número solicitados no TestFlight.')
	}

	const buildPath = '/builds/' + encodeURIComponent(build.id)
	const prerelease = await client.get<JsonApiDocument<{ version: string; platform: string }>>(buildPath + '/preReleaseVersion')
	if (prerelease.data?.type !== 'preReleaseVersions' || prerelease.data.attributes.version !== input.version ||
		prerelease.data.attributes.platform !== 'IOS') fail('A versão ou plataforma do build no TestFlight diverge do solicitado.')
	const path = buildPath + '/betaBuildLocalizations?limit=200'
	const localizations = await client.get<JsonApiCollection<{ locale: string; whatsNew?: string }>>(path)
	const matches = localizations.data.filter(({ attributes }) => attributes.locale === 'pt-BR')
	if (localizations.links?.next || matches.length > 1) fail('Localização pt-BR ambígua no TestFlight.')
	const [existing] = matches
	const type = 'betaBuildLocalizations'
	if (existing) {
		if (existing.type !== type || !existing.id) fail('Localização inesperada no TestFlight.')
		if (existing.attributes.whatsNew === input.text) return false
		await client.patch('/betaBuildLocalizations/' + encodeURIComponent(existing.id), {
			data: { id: existing.id, type, attributes: { whatsNew: input.text } },
		})
	} else {
		await client.post('/betaBuildLocalizations', {
			data: { type, attributes: { locale: 'pt-BR', whatsNew: input.text },
				relationships: { build: { data: { type: 'builds', id: build.id } } } },
		})
	}
	return true
}
