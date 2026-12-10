'use client'

import { createContext } from 'react'

/** Deployment class supplied by the server layout, never a client build flag. */
export const PreviewDeploymentContext = createContext(false)
