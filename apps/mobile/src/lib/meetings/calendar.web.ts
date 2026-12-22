import type { CalendarEvent } from '@undertone/core/types'

// The web preview has no phone calendar.

export type CalendarAccess = 'granted' | 'ask' | 'blocked' | 'unavailable'

export const calendarAccess = async (): Promise<CalendarAccess> => 'unavailable'
export const requestCalendarAccess = async (): Promise<CalendarAccess> => 'unavailable'
export const currentCalendarEvent = async (): Promise<CalendarEvent | null> => null
export const findCalendarEvent = async (_id: string): Promise<CalendarEvent | null> => null
export const refreshEventReminders = async (_enabled: boolean): Promise<number> => 0
