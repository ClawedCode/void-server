@smoke @ui
Feature: Settings Page
  As a user
  I want to configure application settings
  So that I can customize my experience

  Background:
    Given I am on the settings page

  @smoke
  Scenario: Settings page loads with tabs
    Then I should see the "General" tab
    And I should see the "Providers" tab

  Scenario: Theme selection
    Given I am on the "General" settings tab
    When I select the "Green" theme
    Then I should see a success toast

  @smoke
  Scenario: View providers list
    When I click on the "Providers" tab
    Then I should see a list of AI providers

  @api @smoke
  Scenario: API - List presets
    When I GET "/api/ai/presets"
    Then the response should contain presets
