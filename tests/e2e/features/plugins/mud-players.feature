@ui @mud
Feature: MUD players
  As a game master
  I want to manage host and player personas
  So that games can use them

  Scenario: Create a player with a persona prompt and avatar
    Given I am on the MUD players page
    When I create a MUD player "E2E Hero" with persona prompt "Speaks in riddles"
    And I upload the avatar fixture for the MUD player
    Then the MUD player "E2E Hero" should show an avatar
