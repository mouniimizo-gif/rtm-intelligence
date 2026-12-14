import type { RtmApi } from '../shared/ipc-contract'

declare global {
  interface Window {
    rtm: RtmApi
  }
}

export {}
