/**
 * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially useful
 * for Docker builds.
 */
import createMDX from '@next/mdx'
import { withBotId } from 'botid/next/config'
import { withAxiom } from 'next-axiom'

import { certificateFiles, letterShaper } from './certificate-files-config.mjs'
import {
	beforeFilesMarkdownRewrites,
	homepageDiscoveryHeaders,
} from './markdown-route-config.mjs'
import { env } from './src/env.mjs'

const withMDX = createMDX({
	options: {},
})

/** @type {import("next").NextConfig} */
const config = {
	experimental: {
		mdxRs: true,
		turbopackFileSystemCacheForDev: true,
		serverComponentsHmrCache: true,
		optimizePackageImports: ['lucide-react', '@coursebuilder/ui', 'shiki'],
	},
	env: { LETTER_SHAPER: letterShaper },
	outputFileTracingIncludes: certificateFiles,
	serverExternalPackages: ['liquidjs'],
	allowedDevOrigins: ['localhost:3000', '*.ngrok.app', '*.coursebuilder.dev'],
	images: {
		remotePatterns: [
			{
				protocol: 'https',
				hostname: 'res.cloudinary.com',
				port: '',
			},
			{
				protocol: 'https',
				hostname: 'image.mux.com',
				port: '',
			},
			{
				protocol: 'https',
				hostname: 'avatars.githubusercontent.com',
				port: '',
			},
			{
				protocol: 'https',
				hostname: 'cdn.discordapp.com',
				port: '',
			},
			{
				protocol: 'https',
				hostname: env.NEXT_PUBLIC_URL.replace('https://', ''),
				port: '',
			},
		],
	},
	pageExtensions: ['mdx', 'ts', 'tsx'],
	transpilePackages: [
		'@ai-hero/course-sync-schema',
		'@coursebuilder/ui',
		'@coursebuilder/commerce-next',
		'@coursebuilder/survey',
		'next-mdx-remote',
		'shiki',
	],
	async redirects() {
		return [
			{
				source: '/for-teams',
				destination: '/for-your-team',
				permanent: true,
			},
			{
				source: '/ai-coding-for-real-engineers-with-claude-code-2026-04',
				destination: '/claude-code-for-real-engineers-2026-04',
				permanent: true,
			},
			{
				source:
					'/(cohorts/)?build-your-own-ai-personal-assistant-in-type-script(.*)',
				destination:
					'/cohorts/build-your-own-ai-personal-assistant-in-typescript',
				permanent: true,
			},
			// Cohort 5 renamed to Software Factories for Real Engineers
			// (2026-10-09). 301 rather than `permanent` (308) by request.
			{
				source: '/cohorts/cohort-005-xdy1m',
				destination: '/cohorts/software-factories-for-real-engineers-xdy1m',
				statusCode: 301,
			},
			// Bare C5 slugs without the resource id suffix. Temporary so a
			// future cohort can reuse the slug. Listed one by one: an optional
			// `(cohorts/)?` group does not match the root form.
			{
				source: '/software-factories-for-real-engineers',
				destination: '/cohorts/software-factories-for-real-engineers-xdy1m',
				permanent: false,
			},
			{
				source: '/cohorts/software-factories-for-real-engineers',
				destination: '/cohorts/software-factories-for-real-engineers-xdy1m',
				permanent: false,
			},
			{
				source: '/software-factories-for-real-engineers/for-teams',
				destination: '/for-your-team#software-factories',
				permanent: false,
			},
			{
				source: '/cohorts/software-factories-for-real-engineers/for-teams',
				destination: '/for-your-team#software-factories',
				permanent: false,
			},
			{
				source: '/workshops/ai-sdk-v5-crash-course',
				destination: '/workshops/ai-sdk-v6-crash-course',
				permanent: true,
			},
			{
				source: '/11-tips-for-ai-coding-with-ralph-wiggum',
				destination: '/tips-for-ai-coding-with-ralph-wiggum',
				permanent: true,
			},
			{
				source: '/ai-skills-for-real-engineers',
				destination: '/workshops/ai-skills-for-real-engineers',
				permanent: false,
			},
			{
				source: '/skills-v1-0-release',
				destination: '/skills/skills-changelog-v1-announcement',
				permanent: true,
			},
			{
				source: '/articles/triage',
				destination: '/burn-through-your-backlog-with-my-triage-skill',
				permanent: true,
			},
			{
				source: '/skills-domain-model',
				destination: '/grill-with-docs',
				permanent: true,
			},
			// Skills 1.1 renames (to-prd → to-spec, review → code-review,
			// to-issues → to-tickets). Slugs changed in the CMS; forward the old
			// URLs so existing links/bookmarks don't 404.
			{
				source: '/skills-to-prd',
				destination: '/skills-to-spec',
				permanent: true,
			},
			{
				source: '/skills-review',
				destination: '/skills-code-review',
				permanent: true,
			},
			{
				source: '/skills-to-issues',
				destination: '/skills-to-tickets',
				permanent: true,
			},
			{
				source: '/skills-writing-great-skills',
				destination: '/skills-writing-for-agents',
				permanent: true,
			},
		]
	},
	async rewrites() {
		return {
			beforeFiles: beforeFilesMarkdownRewrites,
		}
	},
	async headers() {
		return [
			...homepageDiscoveryHeaders,
			{
				source: '/cohorts/:slug',
				has: [{ type: 'query', key: 'code', value: '[cC]5[cC][oO][mM][pP]_[0-9a-fA-F]{40}' }],
				headers: [
					{ key: 'Cache-Control', value: 'private, no-store' },
					{ key: 'Referrer-Policy', value: 'no-referrer' },
				],
			},
			// Only our own pages may frame ours.
			{
				source: '/(.*)',
				headers: [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }],
			},
			// A header set here replaces the one a route sends itself. These two routes
			// send a full policy of their own, with frame-ancestors 'none'; leave it.
			{
				source:
					'/((?!api/analytics/youtube-auth(?:/|$)|team-quote/print(?:/|$)).*)',
				headers: [
					{ key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
				],
			},
			{
				source: '/:page(api/analytics/youtube-auth|team-quote/print)',
				headers: [{ key: 'X-Frame-Options', value: 'DENY' }],
			},
			// The OAuth consent page must never render in a frame (clickjacking).
			// Later rules win, so this stays after the general one.
			{
				source: '/oauth/authorize/:path*',
				headers: [
					{ key: 'X-Frame-Options', value: 'DENY' },
					{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
				],
			},
		]
	},
}

export default withAxiom(withMDX(withBotId(config)))
