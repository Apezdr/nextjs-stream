// Shared by the Library page's parts. No imports, so server and client use the same.
const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600'

export const BUTTON = `inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-50 ${FOCUS}`
export const BAR_BUTTON =
  'inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-md border border-gray-600 px-4 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white'
export const DANGER_BUTTON =
  'inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-md bg-red-700 px-4 text-sm font-semibold text-white hover:bg-red-600 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500'
export const TABLE = 'w-full border-separate border-spacing-0 overflow-clip rounded-lg border border-gray-200 bg-white text-left text-sm text-gray-700'
export const HEAD_CELL = 'h-11 whitespace-nowrap border-b border-gray-200 bg-gray-50 px-3 text-[13px] font-semibold text-gray-600 sm:px-4'
export const CELL = 'border-b border-gray-100 px-3 py-1.5 align-middle group-last:border-b-0 sm:px-4'
export const SMALL = 'block text-[13px] text-gray-500'
export { FOCUS }
