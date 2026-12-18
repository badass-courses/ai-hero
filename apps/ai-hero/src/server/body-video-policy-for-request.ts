import { getAbility, type User } from '@/ability'
import type { BodyVideoPolicy } from '@/lib/body-video-authorization'
import type { RequestAuth } from '@/server/ability-for-request'
import {
	canCreateContentRelation,
	canUpdateContentRelation,
} from '@/server/pat-scopes'

/** Token scopes authorize the operation; the live owner role authorizes the video. */
export function bodyVideoPolicyForRequest(
	auth: Omit<RequestAuth, 'user'> & { user: User },
	operation: 'create' | 'update' = 'update',
): BodyVideoPolicy {
	const canEmbed = operation === 'create'
		? canCreateContentRelation
		: canUpdateContentRelation
	return auth.authMethod === 'personal-access-token'
		? {
				ability: getAbility({ user: auth.user }),
				allowEmbeds: canEmbed(auth.ability),
			}
		: { ability: auth.ability }
}
