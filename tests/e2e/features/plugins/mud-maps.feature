@ui @mud
Feature: MUD maps and templates
  As a game master
  I want to generate maps and draw layout templates
  So that games can start from layouts I like

  Scenario: Generate and save a map
    Given I am on the MUD maps library
    When I generate a MUD map with theme "terminal" and seed 42
    Then the MUD map preview should show at least 1 area
    When I save the generated MUD map as "E2E Seed 42 Map"
    Then the MUD map list should show "E2E Seed 42 Map"

  Scenario: Save a visual template from the builder
    Given I am on the MUD template builder
    When I add a "Start Area" to the template
    And I save the template as "e2e-template"
    Then the MUD template list should show "e2e-template"
