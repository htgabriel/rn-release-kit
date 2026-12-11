import { fail } from '../../exec/run.js'
import type { AndroidPublisherClient } from './client.js'
import type { PlayTrack } from './tracks.js'

type Google = Pick<AndroidPublisherClient, 'get' | 'put' | 'post' | 'delete'>

function appPath(packageName: string): string {
	return '/applications/' + encodeURIComponent(packageName)
}

export async function checkInternalNotesAccess(client: Google, packageName: string): Promise<void> {
	// Official read-only endpoint; opening an Edit could invalidate another Edit from this user.
	await client.get(appPath(packageName) + '/tracks/internal/releases')
}

export async function setInternalNotes(
	client: Google,
	input: { packageName: string; buildNumber: string; text: string },
): Promise<boolean> {
	const edits = appPath(input.packageName) + '/edits'
	const edit = await client.post<{ id: string }>(edits)
	if (!edit.id) fail('A Play não devolveu um ID para o edit.')
	const path = edits + '/' + encodeURIComponent(edit.id)
	const trackPath = path + '/tracks/internal'
	let committed = false
	try {
		const track = await client.get<PlayTrack>(trackPath)
		if (track.track !== 'internal') fail('A Play retornou uma faixa diferente de internal.')
		const releases = track.releases ?? []
		const matches = releases.filter(({ versionCodes }) => versionCodes?.includes(input.buildNumber))
		const [target] = matches
		if (matches.length !== 1 || target?.versionCodes?.length !== 1 || target.status !== 'completed') {
			fail('O versionCode precisa pertencer a uma única release ativa e exclusiva da faixa internal.')
		}
		const notes = target.releaseNotes ?? []
		const pt = notes.filter(({ language }) => language === 'pt-BR')
		if (pt.length > 1) fail('Localização pt-BR ambígua na faixa internal.')
		if (pt[0]?.text === input.text) return false
		const releaseNotes = pt.length
			? notes.map(note => note.language === 'pt-BR' ? { ...note, text: input.text } : note)
			: [...notes, { language: 'pt-BR', text: input.text }]
		await client.put(trackPath, { ...track, releases: releases.map(release => release === target ? { ...release, releaseNotes } : release) })
		await client.post(path + ':validate')
		// Do not submit any pending changes for review; do not retry with this guard removed.
		await client.post(path + ':commit?changesNotSentForReview=true&changesInReviewBehavior=ERROR_IF_IN_REVIEW')
		committed = true
		return true
	} finally {
		if (!committed) await client.delete(path).catch(() => {})
	}
}
