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
    And I should see the "AI" tab

  Scenario: Theme selection
    Given I am on the "General" settings tab
    When I select the "Green" theme
    Then I should see a success toast

  @smoke
  Scenario: View AI setup recommendation
    When I click on the "AI" tab
    Then I should see the AI recommendation card
    And I should see the AI setup step checklist

  @smoke
  Scenario: Old providers URL redirects to AI
    When I open the legacy settings providers URL
    Then I should be on the settings AI tab

  @api @smoke
  Scenario: API - List presets
    When I GET "/api/ai/presets"
    Then the response should contain presets

  @smoke
  Scenario: AI Presets view lists preset cards with readiness
    When I open the AI "presets" view
    Then I should see preset cards with readiness pills

  @smoke
  Scenario: AI Runtimes view shows Splash and Ollama
    When I open the AI "runtimes" view
    Then I should see the Splash and Ollama cards

  @smoke
  Scenario: AI Software view lists the CLIs
    When I open the AI "software" view
    Then I should see software rows for Claude Code, Antigravity, Codex and Ollama

  @ai-editor
  Scenario: Create and delete a preset with the editor
    When I open the AI "presets" view
    And I create the preset "e2e-editor" on Claude Code and Splash
    Then I should see the "e2e-editor" preset card with a pill naming Splash
    When I delete the "e2e-editor" preset in the UI
    Then the "e2e-editor" preset card should be gone
