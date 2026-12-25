# The Xcode project of App.swift.
require 'xcodeproj'

project = Xcodeproj::Project.new('App.xcodeproj')
target = project.new_target(:application, 'App', :ios, '15.0')
target.add_file_references([project.main_group.new_file('App.swift')])
target.build_configurations.each do |c|
  c.build_settings.merge!('GENERATE_INFOPLIST_FILE' => 'YES', 'PRODUCT_BUNDLE_IDENTIFIER' => 'dev.briefy.builds', 'SWIFT_VERSION' => '5.0')
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(target, nil)
scheme.save_as(project.path, 'App', true)
