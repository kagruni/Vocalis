Pod::Spec.new do |s|
  s.name           = 'UndertoneMeeting'
  s.version        = '0.1.0'
  s.summary        = 'Meeting recording for the Undertone Notetaker'
  s.description    = 'Records meetings to disk in one-minute files with AVAudioEngine, keeps going in the background and through calls, shows a Live Activity, and schedules start-of-event reminders.'
  s.author         = 'Undertone'
  s.homepage       = 'https://example.invalid/undertone'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'
  # MeetingPartWriter and MeetingManifest (native/UndertoneKit), and the Darwin notification helper.
  s.dependency 'UndertoneShared'
  s.frameworks = 'AVFoundation', 'ActivityKit', 'CallKit', 'UserNotifications'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
