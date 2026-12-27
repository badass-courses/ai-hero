import {
	logger as coreLogger,
	setLogger,
} from '@coursebuilder/core/providers/logger'
import { cleanLog } from '@coursebuilder/utils/clean-log'
import { logger } from '@coursebuilder/utils/logger'

const { debug } = coreLogger

/**
 * Core has its own copy of the logger our packages share. This sends its lines
 * through the shared one, which masks email addresses. Import it next to a core
 * provider. `debug` stays core's own, since the buy path turns the shared one off.
 */
setLogger({
	error: logger.error,
	warn: logger.warn,
	info: logger.info,
	debug: (message, metadata) => debug(message, cleanLog(metadata)),
})
