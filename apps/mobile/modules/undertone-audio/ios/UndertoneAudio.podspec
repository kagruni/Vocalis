Pod::Spec.new do |s|
  s.name           = 'UndertoneAudio'
  s.version        = '0.1.0'
  s.summary        = 'Microphone capture for Undertone'
  s.description    = '16 kHz mono 16-bit PCM capture with AVAudioEngine, written to a file, with levels and interruptions.'
  s.author         = 'Undertone'
  s.homepage       = 'https://example.invalid/undertone'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
