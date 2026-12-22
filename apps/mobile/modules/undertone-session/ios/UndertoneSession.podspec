Pod::Spec.new do |s|
  s.name           = 'UndertoneSession'
  s.version        = '0.1.0'
  s.summary        = 'Background dictation sessions for the Undertone keyboard'
  s.description    = 'Engine B: keeps a background audio session open and records for the keyboard on request, talking to it through the App Group and Darwin notifications.'
  s.author         = 'Undertone'
  s.homepage       = 'https://example.invalid/undertone'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'
  s.dependency 'UndertoneShared'
  # The Live Activity that shows a running session, with Stop.
  s.dependency 'UndertoneActivity'
  s.frameworks = 'AVFoundation', 'Speech'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
