Pod::Spec.new do |s|
  s.name           = 'UndertoneActivity'
  s.version        = '0.1.0'
  s.summary        = 'Live Activities, widget data and App Intent commands for Undertone'
  s.description    = 'Shows the recording Live Activity for in-app dictation and keyboard sessions, keeps the widgets\' last transcript, and passes Stop and Cancel from App Intents to the recorder.'
  s.author         = 'Undertone'
  s.homepage       = 'https://example.invalid/undertone'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'
  s.dependency 'UndertoneShared'
  s.frameworks = 'ActivityKit', 'WidgetKit'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
